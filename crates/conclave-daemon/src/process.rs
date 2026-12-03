use crate::launch::Plan;
use portable_pty::{Child, MasterPty, PtySize};
use std::io::{self, Read, Write};
#[cfg(unix)]
use std::os::fd::RawFd;
use std::process::{self, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, mpsc};

#[derive(Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Io {
    Pty,
    Pipe,
}

pub struct Process {
    pub pid: u32,
    pub io: Io,
    input: mpsc::Sender<Input>,
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    root_exited: AtomicBool,
    #[cfg(windows)]
    killer: Option<Mutex<Box<dyn portable_pty::ChildKiller + Send + Sync>>>,
}

pub type WriteResult = Result<(), &'static str>;

struct Input {
    data: String,
    done: Box<dyn FnOnce(WriteResult) + Send>,
}

fn input(mut writer: impl Write + Send + 'static) -> mpsc::Sender<Input> {
    let (tx, rx) = mpsc::channel::<Input>();
    std::thread::spawn(move || {
        for Input { data, done } in rx {
            done(
                writer
                    .write_all(data.as_bytes())
                    .and_then(|()| writer.flush())
                    .map_err(|_| "stdin-not-writable"),
            );
        }
    });
    tx
}

pub enum Wait {
    Pty(Box<dyn Child + Send + Sync>),
    Pipe(process::Child),
}

pub enum Spawned {
    Running(Started),
    Exited { code: i64, output: String },
}

pub struct Started {
    pub process: Arc<Process>,
    pub child: Wait,
    pub stdout: Box<dyn Read + Send>,
    pub stderr: Option<Box<dyn Read + Send>>,
}

pub fn size(cols: u64, rows: u64) -> PtySize {
    PtySize {
        cols: cols as u16,
        rows: rows as u16,
        pixel_width: 0,
        pixel_height: 0,
    }
}

pub fn start_pty(plan: Plan, size: PtySize) -> Result<Spawned, String> {
    // portable-pty falls back to $HOME. A failed chdir in the Unix PTY ends the session.
    if let Err(error) = directory(&plan.cwd) {
        #[cfg(unix)]
        return Ok(Spawned::Exited {
            code: 1,
            output: if cfg!(target_os = "macos") {
                String::new()
            } else {
                pty_error("chdir(2) failed.", &error)
            },
        });
        #[cfg(windows)]
        return Err(error.to_string());
    }
    let pair = portable_pty::native_pty_system()
        .openpty(size)
        .map_err(|err| err.to_string())?;
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    configure_terminal(
        pair.master
            .as_raw_fd()
            .ok_or("PTY descriptor unavailable")?,
    )
    .map_err(|error| error.to_string())?;
    let reader = pair
        .master
        .try_clone_reader()
        .map_err(|err| err.to_string())?;
    let writer = pair.master.take_writer().map_err(|err| err.to_string())?;
    let mut command = portable_pty::CommandBuilder::new(plan.file);
    command.args(plan.args);
    command.cwd(plan.cwd);
    command.env_clear();
    for (key, value) in plan.env {
        command.env(key, value);
    }
    let child = match pair.slave.spawn_command(command) {
        Ok(child) => child,
        Err(error) => {
            #[cfg(unix)]
            if let Some(error) = error.downcast_ref::<io::Error>() {
                return Ok(Spawned::Exited {
                    code: 1,
                    output: if cfg!(target_os = "macos") {
                        String::new()
                    } else {
                        pty_error("execvp(3) failed.", error)
                    },
                });
            }
            return Err(error.to_string());
        }
    };
    let pid = child.process_id().ok_or("PTY child PID unavailable")?;
    Ok(Spawned::Running(Started {
        process: Arc::new(Process {
            pid,
            io: Io::Pty,
            input: input(writer),
            master: Mutex::new(Some(pair.master)),
            root_exited: AtomicBool::new(false),
            #[cfg(windows)]
            killer: Some(Mutex::new(child.clone_killer())),
        }),
        child: Wait::Pty(child),
        stdout: reader,
        stderr: None,
    }))
}

fn directory(path: &std::path::Path) -> io::Result<()> {
    if path.metadata()?.is_dir() {
        Ok(())
    } else {
        Err(io::Error::from_raw_os_error(libc::ENOTDIR))
    }
}

#[cfg(unix)]
fn pty_error(operation: &str, error: &io::Error) -> String {
    let message = error.to_string();
    let text = message
        .rsplit_once(" (os error ")
        .map_or(message.as_str(), |(text, _)| text);
    format!("{operation}: {text}\r\n")
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn configure_terminal(fd: RawFd) -> io::Result<()> {
    // Keep canonical echo, UTF-8 erase, and terminal control keys aligned with node-pty.
    let mut term: libc::termios = unsafe { std::mem::zeroed() };
    term.c_iflag =
        libc::ICRNL | libc::IXON | libc::IXANY | libc::IMAXBEL | libc::BRKINT | libc::IUTF8;
    term.c_oflag = libc::OPOST | libc::ONLCR;
    term.c_cflag = libc::CREAD | libc::CS8 | libc::HUPCL;
    term.c_lflag = libc::ICANON
        | libc::ISIG
        | libc::IEXTEN
        | libc::ECHO
        | libc::ECHOE
        | libc::ECHOK
        | libc::ECHOKE
        | libc::ECHOCTL;
    for (key, value) in [
        (libc::VEOF, 4),
        (libc::VEOL, 255),
        (libc::VEOL2, 255),
        (libc::VERASE, 127),
        (libc::VWERASE, 23),
        (libc::VKILL, 21),
        (libc::VREPRINT, 18),
        (libc::VINTR, 3),
        (libc::VQUIT, 28),
        (libc::VSUSP, 26),
        (libc::VSTART, 17),
        (libc::VSTOP, 19),
        (libc::VLNEXT, 22),
        (libc::VDISCARD, 15),
        (libc::VMIN, 1),
        (libc::VTIME, 0),
    ] {
        term.c_cc[key] = value;
    }
    #[cfg(target_os = "macos")]
    {
        term.c_cc[libc::VDSUSP] = 25;
        term.c_cc[libc::VSTATUS] = 20;
    }
    // The master and slave share terminal settings.
    let result = unsafe {
        libc::cfsetispeed(&mut term, libc::B38400);
        libc::cfsetospeed(&mut term, libc::B38400);
        libc::tcsetattr(fd, libc::TCSANOW, &term)
    };
    if result == -1 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

pub fn start_pipe(plan: Plan) -> io::Result<Started> {
    let mut command = process::Command::new(plan.file);
    command
        .args(plan.args)
        .current_dir(plan.cwd)
        .env_clear()
        .envs(plan.env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // The agent owns a session and group. Killing the group reaches its descendants.
        unsafe {
            command.pre_exec(|| {
                if libc::setsid() < 0 {
                    Err(io::Error::last_os_error())
                } else {
                    Ok(())
                }
            });
        }
    }
    #[cfg(windows)]
    hide_window(&mut command);
    let mut child = command.spawn()?;
    let writer = child.stdin.take().expect("piped stdin");
    let stdout = child.stdout.take().expect("piped stdout");
    let stderr = child.stderr.take().expect("piped stderr");
    Ok(Started {
        process: Arc::new(Process {
            pid: child.id(),
            io: Io::Pipe,
            input: input(writer),
            master: Mutex::new(None),
            root_exited: AtomicBool::new(false),
            #[cfg(windows)]
            killer: None,
        }),
        child: Wait::Pipe(child),
        stdout: Box::new(stdout),
        stderr: Some(Box::new(stderr)),
    })
}

#[cfg(windows)]
fn hide_window(command: &mut process::Command) {
    use std::os::windows::process::CommandExt;
    command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
}

impl Wait {
    pub fn finish(&mut self) -> i64 {
        match self {
            Self::Pty(child) => child.wait().map_or(-1, |status| {
                // node-pty sends exitCode=0 and a separate signal value on POSIX.
                if status.signal().is_some() {
                    0
                } else {
                    i64::from(status.exit_code())
                }
            }),
            Self::Pipe(child) => child.wait().map_or(-1, |status| {
                #[cfg(unix)]
                {
                    use std::os::unix::process::ExitStatusExt;
                    if let Some(signal) = status.signal() {
                        return i64::from(128 + signal);
                    }
                }
                status.code().map_or(-1, i64::from)
            }),
        }
    }
}

impl Process {
    pub fn write(&self, data: String, done: impl FnOnce(WriteResult) + Send + 'static) {
        if self.io == Io::Pipe && self.root_exited.load(Ordering::Acquire) {
            done(Err("session-exited"));
        } else if let Err(mpsc::SendError(request)) = self.input.send(Input {
            data,
            done: Box::new(done),
        }) {
            (request.done)(Err("stdin-not-writable"));
        }
    }

    pub fn resize(&self, size: PtySize) -> Result<(), String> {
        if let Some(master) = &*self.master.lock().unwrap() {
            master.resize(size).map_err(|err| err.to_string())?;
        }
        Ok(())
    }

    pub fn kill(&self, force: bool) {
        #[cfg(unix)]
        {
            let pid = self.pid as libc::pid_t;
            match self.io {
                Io::Pipe => {
                    unsafe { libc::kill(-pid, if force { libc::SIGKILL } else { libc::SIGTERM }) };
                }
                Io::Pty if !self.root_exited.load(Ordering::Acquire) => {
                    unsafe { libc::kill(pid, if force { libc::SIGKILL } else { libc::SIGHUP }) };
                }
                Io::Pty => {}
            }
        }
        #[cfg(windows)]
        {
            let _ = force;
            if self.root_exited.load(Ordering::Acquire) {
                return;
            }
            if let Some(killer) = &self.killer {
                let _ = killer.lock().unwrap().kill();
            } else {
                let mut command = process::Command::new("taskkill.exe");
                hide_window(&mut command);
                let _ = command
                    .args(["/pid", &self.pid.to_string(), "/T", "/F"])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
            }
        }
    }

    pub fn root_exited(&self) {
        self.root_exited.store(true, Ordering::Release);
        #[cfg(windows)]
        {
            // ConPTY closes the output pipe when its console is closed. The reader is already
            // draining it, so close the console before waiting for EOF.
            let console = self.master.lock().unwrap().take();
            drop(console);
        }
    }
    pub fn port_root(&self) -> bool {
        self.io == Io::Pty || !self.root_exited.load(Ordering::Acquire)
    }

    #[cfg(unix)]
    pub fn pty_fd(&self) -> Option<RawFd> {
        self.master.lock().unwrap().as_ref()?.as_raw_fd()
    }

    pub fn output_reader(self: &Arc<Self>, reader: Box<dyn Read + Send>) -> Box<dyn Read + Send> {
        #[cfg(unix)]
        if let Some(fd) = self.pty_fd() {
            return Box::new(PtyReader {
                fd,
                reader,
                process: Arc::clone(self),
                deadline: None,
            });
        }
        reader
    }
}

#[cfg(unix)]
struct PtyReader {
    fd: RawFd,
    reader: Box<dyn Read + Send>,
    process: Arc<Process>,
    deadline: Option<std::time::Instant>,
}

#[cfg(unix)]
impl Read for PtyReader {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        use std::time::{Duration, Instant};
        loop {
            if self.process.root_exited.load(Ordering::Acquire) {
                // A background job can hold the slave after the shell exits.
                let deadline = self
                    .deadline
                    .get_or_insert_with(|| Instant::now() + Duration::from_millis(200));
                if Instant::now() >= *deadline {
                    return Ok(0);
                }
            }
            let mut descriptor = libc::pollfd {
                fd: self.fd,
                events: libc::POLLIN,
                revents: 0,
            };
            let ready = unsafe { libc::poll(&mut descriptor, 1, 20) };
            match ready {
                1 => return self.reader.read(buffer),
                -1 => return Err(io::Error::last_os_error()),
                _ => {}
            }
        }
    }
}
