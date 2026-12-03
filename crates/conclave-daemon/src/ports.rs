use serde::{Deserialize, Deserializer, Serialize};
use std::collections::{HashMap, HashSet};

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[path = "ports/unix.rs"]
mod platform;
#[cfg(windows)]
#[path = "ports/windows.rs"]
mod platform;

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
mod platform {
    use super::*;

    pub(super) fn snapshot() -> Result<ProcessSnapshot, String> {
        Err(format!("unsupported platform: {}", std::env::consts::OS))
    }

    pub(super) fn cwd(_: impl Iterator<Item = u32>) -> HashMap<u32, String> {
        HashMap::new()
    }

    pub(super) fn owners(_: impl Iterator<Item = u32>) -> HashMap<u32, String> {
        HashMap::new()
    }

    pub(super) fn stop(_: &ProcessIdentity) -> Result<(), String> {
        Err(format!("unsupported platform: {}", std::env::consts::OS))
    }
}

pub(crate) struct PortSession {
    pub(crate) session_id: String,
    pub(crate) pid: u32,
    pub(crate) can_stop_root: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PortRef {
    session_id: String,
    #[serde(deserialize_with = "crate::wire::positive")]
    pid: u64,
    started_at: String,
    #[serde(deserialize_with = "deserialize_port")]
    port: u16,
    address: String,
}

impl PortRef {
    fn valid(&self) -> bool {
        !self.started_at.is_empty() && !self.address.is_empty()
    }
}

fn deserialize_port<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u16, D::Error> {
    u16::try_from(crate::wire::positive(deserializer)?)
        .map_err(|_| serde::de::Error::custom("port must be between 1 and 65535"))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HostedPort {
    #[serde(flatten)]
    reference: PortRef,
    command: String,
    can_stop: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    cwd: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    owner: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
struct ProcessIdentity {
    pid: u32,
    parent_pid: u32,
    started_at: String,
    command: String,
}

#[derive(Debug, PartialEq, Eq)]
struct Listener {
    pid: u32,
    address: String,
    port: u16,
}

#[derive(Debug, Default)]
struct ProcessSnapshot {
    processes: Vec<ProcessIdentity>,
    listeners: Vec<Listener>,
}

impl ProcessSnapshot {
    fn hosted_ports(&self, sessions: &[PortSession]) -> Vec<HostedPort> {
        let mut seen = HashSet::new();
        let processes: HashMap<_, _> = self.processes.iter().map(|p| (p.pid, p)).collect();
        let roots: HashMap<_, _> = sessions
            .iter()
            .map(|session| (session.pid, session))
            .collect();
        let listeners: Vec<_> = self
            .listeners
            .iter()
            .filter_map(|listener| {
                let identity = processes.get(&listener.pid)?;
                seen.insert((listener.pid, &listener.address, listener.port))
                    .then(|| {
                        (
                            listener,
                            *identity,
                            session_of(identity, &processes, &roots),
                        )
                    })
            })
            .collect();
        let strays: HashSet<_> = listeners
            .iter()
            .filter(|(_, _, session)| session.is_none())
            .map(|(listener, _, _)| listener.pid)
            .collect();
        build_ports(listeners, &platform::owners(strays.into_iter()))
    }

    fn verified_stop(
        &self,
        ports: &[HostedPort],
        reference: &PortRef,
    ) -> Result<&ProcessIdentity, &'static str> {
        let port = ports
            .iter()
            .find(|port| &port.reference == reference)
            .ok_or("port-process-changed")?;
        if !port.can_stop {
            return Err("port-process-protected");
        }
        self.processes
            .iter()
            .find(|identity| u64::from(identity.pid) == reference.pid)
            .ok_or("port-process-changed")
    }
}

fn session_of<'a>(
    identity: &ProcessIdentity,
    processes: &HashMap<u32, &ProcessIdentity>,
    roots: &HashMap<u32, &'a PortSession>,
) -> Option<&'a PortSession> {
    let mut ancestor = identity;
    let mut visited = HashSet::new();
    while visited.insert(ancestor.pid) {
        if let Some(root) = roots.get(&ancestor.pid) {
            return Some(root);
        }
        ancestor = processes.get(&ancestor.parent_pid)?;
    }
    None
}

fn build_ports(
    listeners: Vec<(&Listener, &ProcessIdentity, Option<&PortSession>)>,
    owners: &HashMap<u32, String>,
) -> Vec<HostedPort> {
    let mut ports: Vec<_> = listeners
        .into_iter()
        .filter_map(|(listener, identity, session)| {
            let owner = if session.is_none() {
                Some(owners.get(&listener.pid)?.clone())
            } else {
                None
            };
            Some(HostedPort {
                reference: PortRef {
                    session_id: session
                        .map(|session| session.session_id.clone())
                        .unwrap_or_default(),
                    pid: u64::from(listener.pid),
                    started_at: identity.started_at.clone(),
                    port: listener.port,
                    address: listener.address.clone(),
                },
                command: identity.command.clone(),
                can_stop: session.is_none_or(|root| root.pid != listener.pid || root.can_stop_root),
                cwd: None,
                owner,
            })
        })
        .collect();
    ports.sort_by(|a, b| {
        let a = &a.reference;
        let b = &b.reference;
        (a.port, a.pid).cmp(&(b.port, b.pid)).then_with(|| {
            // Node's localeCompare sorts IPv6 wildcard colons before the IPv4 wildcard.
            let order = |byte| match byte {
                b':' => 0,
                b'.' => 1,
                b'*' => 2,
                b'%' => 3,
                byte => byte,
            };
            a.address
                .bytes()
                .map(order)
                .cmp(b.address.bytes().map(order))
        })
    });
    ports
}

pub(crate) fn list(sessions: impl Fn() -> Vec<PortSession>) -> Result<Vec<HostedPort>, String> {
    let snapshot = platform::snapshot()?;
    let mut ports = snapshot.hosted_ports(&sessions());
    let pids: HashSet<_> = ports
        .iter()
        .filter_map(|port| u32::try_from(port.reference.pid).ok())
        .collect();
    let cwd = platform::cwd(pids.into_iter());
    for port in &mut ports {
        port.cwd = u32::try_from(port.reference.pid)
            .ok()
            .and_then(|pid| cwd.get(&pid).cloned());
    }
    Ok(ports)
}

pub(crate) fn stop(
    sessions: impl Fn() -> Vec<PortSession>,
    reference: PortRef,
) -> Result<(), String> {
    if !reference.valid() {
        return Err("invalid-params".into());
    }
    let snapshot = platform::snapshot()?;
    let ports = snapshot.hosted_ports(&sessions());
    platform::stop(snapshot.verified_stop(&ports, &reference)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn process(pid: u32, parent_pid: u32) -> ProcessIdentity {
        ProcessIdentity {
            pid,
            parent_pid,
            started_at: format!("start {pid}"),
            command: "node".into(),
        }
    }

    fn listener(pid: u32) -> Listener {
        Listener {
            pid,
            port: 3000,
            address: "127.0.0.1".into(),
        }
    }

    #[test]
    fn chooses_the_closest_root_and_rejects_invalid_stops() {
        let snapshot = ProcessSnapshot {
            processes: vec![
                process(100, 1),
                process(110, 100),
                process(120, 110),
                process(300_000_000, 300_000_000),
            ],
            listeners: vec![
                listener(120),
                listener(100),
                listener(120),
                listener(300_000_000),
                listener(400),
            ],
        };
        let roots = [
            PortSession {
                session_id: "agent".into(),
                pid: 100,
                can_stop_root: false,
            },
            PortSession {
                session_id: "terminal".into(),
                pid: 110,
                can_stop_root: true,
            },
        ];
        let ports = snapshot.hosted_ports(&roots);
        assert_eq!(ports.len(), 2);
        assert_eq!(ports[0].reference.session_id, "agent");
        assert_eq!(ports[1].reference.session_id, "terminal");
        assert_eq!(
            snapshot.verified_stop(&ports, &ports[0].reference),
            Err("port-process-protected")
        );
        assert_eq!(
            snapshot.verified_stop(&ports, &ports[1].reference),
            Ok(&snapshot.processes[2])
        );
        let mut reference = ports[1].reference.clone();
        reference.started_at = "reused-pid".into();
        assert_eq!(
            snapshot.verified_stop(&ports, &reference),
            Err("port-process-changed")
        );
    }

    #[test]
    fn keeps_a_stray_only_when_its_environment_names_an_owner() {
        let listening = listener(300);
        let identity = process(300, 1);
        assert!(build_ports(vec![(&listening, &identity, None)], &HashMap::new()).is_empty());
        let ports = build_ports(
            vec![(&listening, &identity, None)],
            &HashMap::from([(300, "terminal:example".into())]),
        );
        assert_eq!(ports.len(), 1);
        assert_eq!(ports[0].reference.session_id, "");
        assert_eq!(ports[0].owner.as_deref(), Some("terminal:example"));
        assert!(ports[0].can_stop);
    }

    #[test]
    fn decodes_integral_json_numbers_as_port_identities() {
        let reference: PortRef = serde_json::from_str(
            r#"{"sessionId":"","pid":4294967296.0,"startedAt":"time","port":9000.0,"address":"::"}"#,
        )
        .unwrap();
        assert_eq!(reference.pid, 4_294_967_296);
        assert_eq!(reference.port, 9000);
        assert!(reference.valid());
    }
}
