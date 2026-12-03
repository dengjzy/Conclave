use crate::awake::AwakeService;
use crate::launch::{Launch, PROCESS_OWNER_ENV};
use crate::output::{self, Output};
use crate::ports::{self, PortSession};
use crate::process::{self, Io, Process, Spawned, Started};
use crate::wire::{self, Agent, Request, empty, parse};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};

const PTY_SCROLLBACK: usize = 512 * 1024;
const PIPE_OUTPUT: usize = 8 * 1024 * 1024;
const PIPE_STDERR: usize = 64 * 1024;
const RETENTION: Duration = Duration::from_secs(5 * 60);
const UPGRADE_TIMEOUT: Duration = Duration::from_secs(5 * 60);
const UPGRADE_STOP_GRACE: Duration = Duration::from_secs(2);
const RETIRE_GRACE: Duration = Duration::from_millis(50);

pub type Frame = Arc<[u8]>;
pub type Sender = mpsc::SyncSender<Frame>;
pub type Disconnect = Arc<dyn Fn() + Send + Sync>;

struct Client {
    sender: Sender,
    disconnect: Disconnect,
}

#[derive(Default)]
pub struct Host {
    state: Mutex<State>,
    awake: Mutex<AwakeService>,
    clients: Mutex<HashMap<u64, Client>>,
}

#[derive(Default)]
struct State {
    sessions: Vec<Session>,
    retire_at: Option<Instant>,
}

struct Session {
    id: String,
    io: Io,
    process: Option<Arc<Process>>,
    output: Output,
    stderr: Option<Output>,
    agent: Option<Agent>,
    owner: Option<String>,
    upgrade_id: Option<String>,
    upgrade_timer: Option<Instant>,
    stop_reason: Option<&'static str>,
    exit: Option<(i64, Instant)>,
}

fn frame(value: Value) -> Frame {
    let mut bytes = serde_json::to_vec(&value).expect("serializable wire frame");
    bytes.push(b'\n');
    bytes.into()
}

impl Session {
    fn info(&self) -> Value {
        let mut value = json!({ "sessionId": self.id, "io": self.io, "exited": self.exit.is_some(), "exitCode": self.exit.map(|(code, _)| code) });
        if let Some(agent) = self.agent {
            value["agent"] = json!(agent);
        }
        if let Some(id) = &self.upgrade_id {
            value["upgradeId"] = json!(id);
        }
        if let Some(owner) = &self.owner {
            value["owner"] = json!(owner);
        }
        if let Some(reason) = self.stop_reason {
            value["stopReason"] = json!(reason);
        }
        value
    }

    fn attach(&self) -> Value {
        let (buffer, start, end) = self.output.snapshot();
        let mut value = self.info();
        value["buffer"] = json!(buffer);
        value["bufferStart"] = json!(start);
        value["endOffset"] = json!(end);
        if let Some(stderr) = &self.stderr {
            value["stderr"] = json!(stderr.snapshot().0);
        }
        value
    }

    fn stop_upgrade(&mut self, now: Instant, reason: &'static str) {
        if self.stop_reason.is_some() {
            return;
        }
        self.stop_reason = Some(reason);
        if let Some(process) = &self.process {
            process.kill(false);
        }
        self.upgrade_timer = Some(now + UPGRADE_STOP_GRACE);
    }

    fn tick(&mut self, now: Instant) {
        if self.upgrade_timer.is_none_or(|deadline| now < deadline) || self.exit.is_some() {
            return;
        }
        if self.stop_reason.is_none() {
            self.stop_upgrade(now, "timed-out");
        } else {
            if let Some(process) = &self.process {
                process.kill(true);
            }
            self.upgrade_timer = None;
        }
    }
}

impl State {
    fn get(&mut self, id: &str) -> Result<&mut Session, &'static str> {
        self.sessions
            .iter_mut()
            .find(|session| session.id == id)
            .ok_or("session-not-found")
    }

    fn admit(&self, io: Io, agent: Option<Agent>, upgrade: bool) -> Result<(), &'static str> {
        if self.retire_at.is_some() {
            return Err("daemon-retiring");
        }
        let live = self
            .sessions
            .iter()
            .filter(|session| session.exit.is_none());
        for session in live.clone().filter(|session| session.upgrade_id.is_some()) {
            if upgrade
                || agent.is_some() && session.agent == agent
                || io == Io::Pipe && agent.is_none()
            {
                return Err("agent-cli-maintenance-running");
            }
        }
        if upgrade
            && live.clone().any(|session| {
                session.agent == agent || session.io == Io::Pipe && session.agent.is_none()
            })
        {
            return Err("agent-cli-active");
        }
        Ok(())
    }
}

fn ok() -> Value {
    json!({"ok": true})
}

impl Host {
    pub fn add_client(&self, id: u64, sender: Sender, disconnect: Disconnect) {
        self.clients
            .lock()
            .unwrap()
            .insert(id, Client { sender, disconnect });
    }

    pub fn remove_client(&self, id: u64) {
        self.clients.lock().unwrap().remove(&id);
    }

    fn broadcast(&self, value: Value) {
        let mut clients = self.clients.lock().unwrap();
        if clients.is_empty() {
            return;
        }
        let frame = frame(value);
        clients.retain(|_, client| {
            if client.sender.try_send(Arc::clone(&frame)).is_ok() {
                return true;
            }
            (client.disconnect)();
            false
        });
    }

    fn output(&self, id: &str, text: &str, is_stderr: bool) {
        let mut state = self.state.lock().unwrap();
        let Ok(session) = state.get(id) else { return };
        if is_stderr {
            if let Some(stderr) = &mut session.stderr {
                stderr.append(text);
            }
            self.broadcast(json!({ "event": "stderr", "sessionId": id, "data": text }));
        } else {
            let offset = session.output.append(text);
            self.broadcast(
                json!({ "event": "data", "sessionId": id, "data": text, "offset": offset }),
            );
        }
    }

    fn exited(&self, id: &str, code: i64) {
        let mut state = self.state.lock().unwrap();
        if let Ok(session) = state.get(id) {
            session.exit = Some((code, Instant::now()));
            session.process = None;
            session.upgrade_timer = None;
            self.broadcast(json!({ "event": "exit", "sessionId": id, "exitCode": code }));
        }
    }

    fn ports(&self) -> Vec<PortSession> {
        self.state
            .lock()
            .unwrap()
            .sessions
            .iter()
            .filter_map(|session| {
                let process = session
                    .process
                    .as_ref()
                    .filter(|process| process.port_root())?;
                Some(PortSession {
                    session_id: session.id.clone(),
                    pid: process.pid,
                    can_stop_root: session.io == Io::Pty,
                })
            })
            .collect()
    }

    fn start(
        self: &Arc<Self>,
        launch: Launch,
        io: Io,
        size: Option<wire::Dimensions>,
        upgrade_id: Option<String>,
    ) -> Result<(String, Spawned), String> {
        let mut state = self.state.lock().unwrap();
        let agent = launch.agent;
        state.admit(io, agent, upgrade_id.is_some())?;
        let owner = (io == Io::Pipe)
            .then(|| {
                launch
                    .env
                    .get(PROCESS_OWNER_ENV)
                    .filter(|owner| !owner.is_empty())
                    .cloned()
            })
            .flatten();
        let plan = launch.plan(io == Io::Pty)?;
        let started = match size {
            Some(size) => process::start_pty(plan, process::size(size.cols, size.rows))?,
            // Once planLaunch succeeds, an OS spawn error on a pipe is an asynchronous exit.
            None => process::start_pipe(plan).map_or_else(
                |_| Spawned::Exited {
                    code: -1,
                    output: String::new(),
                },
                Spawned::Running,
            ),
        };
        let id = uuid::Uuid::new_v4().to_string();
        state.sessions.push(Session {
            id: id.clone(),
            io,
            process: match &started {
                Spawned::Running(started) => Some(Arc::clone(&started.process)),
                Spawned::Exited { .. } => None,
            },
            agent,
            owner,
            output: Output::new(if io == Io::Pty {
                PTY_SCROLLBACK
            } else {
                PIPE_OUTPUT
            }),
            stderr: (io == Io::Pipe).then(|| Output::new(PIPE_STDERR)),
            upgrade_timer: upgrade_id
                .as_ref()
                .map(|_| Instant::now() + UPGRADE_TIMEOUT),
            upgrade_id,
            stop_reason: None,
            exit: None,
        });
        Ok((id, started))
    }

    fn watch(self: &Arc<Self>, child_id: String, started: Spawned) {
        let host = Arc::clone(self);
        std::thread::spawn(move || {
            let Started {
                process,
                mut child,
                stdout,
                stderr,
            } = match started {
                Spawned::Running(process) => process,
                Spawned::Exited { code, output } => {
                    if !output.is_empty() {
                        host.output(&child_id, &output, false);
                    }
                    host.exited(&child_id, code);
                    return;
                }
            };
            let output_host = Arc::clone(&host);
            let output_id = child_id.clone();
            let stdout = process.output_reader(stdout);
            let output = std::thread::spawn(move || {
                output::decode(stdout, |text| output_host.output(&output_id, text, false))
            });
            let stderr = stderr.map(|stderr| {
                let error_host = Arc::clone(&host);
                let error_id = child_id.clone();
                std::thread::spawn(move || {
                    output::decode(stderr, |text| error_host.output(&error_id, text, true))
                })
            });
            let code = child.finish();
            process.root_exited();
            let _ = output.join();
            if let Some(stderr) = stderr {
                let _ = stderr.join();
            }
            host.exited(&child_id, code);
        });
    }

    fn spawn_request(
        self: &Arc<Self>,
        method: &str,
        params: Value,
    ) -> Result<(String, Spawned), String> {
        if method == "spawnPipe" {
            return self.start(parse(params)?, Io::Pipe, None, None);
        }
        let (spawn, upgrade) = if method == "spawnCliUpgrade" {
            let wire::Upgrade { spawn, upgrade_id } = parse(params)?;
            if spawn.launch.agent.is_none() || !wire::valid_uuid(&upgrade_id) {
                return Err("invalid-params: expected agent and upgradeId UUID".into());
            }
            (spawn, Some(upgrade_id))
        } else {
            (parse(params)?, None)
        };
        self.start(spawn.launch, Io::Pty, Some(spawn.size), upgrade)
    }

    pub fn dispatch(self: &Arc<Self>, client: Sender, request: Request) {
        let id = request.id;
        let reply = move |result: Result<Value, String>| {
            let value = match result {
                Ok(value) => json!({"id": id, "result": value}),
                Err(error) => json!({"id": id, "error": error}),
            };
            let _ = client.send(frame(value));
        };
        match request.method.as_str() {
            method @ ("spawn" | "spawnPipe" | "spawnCliUpgrade") => {
                match self.spawn_request(method, request.params) {
                    Ok((session_id, started)) => {
                        reply(Ok(json!({"sessionId": session_id})));
                        self.watch(session_id, started);
                    }
                    Err(error) => reply(Err(error)),
                }
            }
            "write" => {
                let params: wire::Write = match parse(request.params) {
                    Ok(params) => params,
                    Err(error) => {
                        reply(Err(error));
                        return;
                    }
                };
                let process = self
                    .state
                    .lock()
                    .unwrap()
                    .get(&params.session_id)
                    .and_then(|session| session.process.clone().ok_or("session-exited"));
                match process {
                    Ok(process) => process.write(params.data, move |result| {
                        reply(result.map(|()| ok()).map_err(String::from))
                    }),
                    Err(error) => reply(Err(error.into())),
                }
            }
            "portsList" | "portsStop" => {
                let host = Arc::clone(self);
                std::thread::spawn(move || reply(host.handle(&request.method, request.params)));
            }
            method => reply(self.handle(method, request.params)),
        }
    }

    fn handle(self: &Arc<Self>, method: &str, params: Value) -> Result<Value, String> {
        match method {
            "info" => {
                empty(params)?;
                Ok(
                    json!({ "version": env!("CARGO_PKG_VERSION"), "pid": std::process::id(), "features": ["agent-cli-maintenance", wire::RUST_FEATURE] }),
                )
            }
            "portsList" => {
                empty(params)?;
                Ok(json!(ports::list(|| self.ports())?))
            }
            "portsStop" => {
                ports::stop(|| self.ports(), parse(params)?)?;
                Ok(ok())
            }
            "awakeSet" => {
                let params: wire::AwakeSet = parse(params)?;
                if !(10_000..=300_000).contains(&params.lease_ms) {
                    return Err("invalid-params: leaseMs out of range".into());
                }
                Ok(json!(
                    self.awake
                        .lock()
                        .unwrap()
                        .set(params.active, params.lease_ms)
                ))
            }
            "awakeStatus" => {
                empty(params)?;
                Ok(json!(self.awake.lock().unwrap().status()))
            }
            "attach" => {
                let params: wire::SessionRef = parse(params)?;
                Ok(self.state.lock().unwrap().get(&params.session_id)?.attach())
            }
            "resize" => {
                let params: wire::Resize = parse(params)?;
                let process = self
                    .state
                    .lock()
                    .unwrap()
                    .get(&params.session_id)?
                    .process
                    .clone();
                if let Some(process) = process {
                    process.resize(process::size(params.size.cols, params.size.rows))?;
                }
                Ok(ok())
            }
            "kill" => {
                let params: wire::Kill = parse(params)?;
                let mut state = self.state.lock().unwrap();
                let session = state.get(&params.session_id)?;
                if let Some(process) = &session.process {
                    if session.upgrade_id.is_some() && !params.force {
                        session.stop_upgrade(Instant::now(), "cancelled");
                    } else {
                        process.kill(params.force);
                    }
                }
                Ok(ok())
            }
            "list" => {
                empty(params)?;
                let sessions: Vec<_> = self
                    .state
                    .lock()
                    .unwrap()
                    .sessions
                    .iter()
                    .map(Session::info)
                    .collect();
                Ok(json!({ "sessions": sessions }))
            }
            "release" => {
                let params: wire::SessionRef = parse(params)?;
                let mut state = self.state.lock().unwrap();
                if state.get(&params.session_id)?.exit.is_none() {
                    return Err("session-running".into());
                }
                state
                    .sessions
                    .retain(|session| session.id != params.session_id);
                Ok(ok())
            }
            "retire" => {
                empty(params)?;
                let mut state = self.state.lock().unwrap();
                let blockers: Vec<_> = state
                    .sessions
                    .iter()
                    .filter(|session| session.exit.is_none())
                    .map(|session| {
                        let mut value = json!({ "sessionId": session.id });
                        if let Some(agent) = session.agent {
                            value["agent"] = json!(agent);
                        }
                        value
                    })
                    .collect();
                if blockers.is_empty() {
                    state
                        .retire_at
                        .get_or_insert_with(|| Instant::now() + RETIRE_GRACE);
                }
                Ok(
                    json!({ "retired": blockers.is_empty(), "live": blockers.len(), "blockers": blockers }),
                )
            }
            _ => Err("unknown-method".into()),
        }
    }

    pub fn tick(&self) -> bool {
        self.awake.lock().unwrap().tick();
        let mut state = self.state.lock().unwrap();
        let now = Instant::now();
        state.sessions.retain(|session| {
            session
                .exit
                .is_none_or(|(_, exited)| now.duration_since(exited) < RETENTION)
        });
        for session in &mut state.sessions {
            session.tick(now);
        }
        state.retire_at.is_some_and(|deadline| now >= deadline)
    }

    pub fn shutdown(&self) {
        self.awake.lock().unwrap().dispose();
        for session in &self.state.lock().unwrap().sessions {
            if let Some(process) = &session.process {
                process.kill(false);
            }
        }
    }
}
