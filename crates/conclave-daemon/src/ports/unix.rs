use super::{Listener, ProcessIdentity, ProcessSnapshot};
use regex::Regex;
use std::collections::HashMap;
use std::io::{self, Read};
use std::process::{Command, Output, Stdio};
use std::sync::{LazyLock, mpsc};
use std::thread;
use std::time::{Duration, Instant};

const OWNER_PREFIX: &str = "CONCLAVE_OWNER=";
const COMMAND_TIMEOUT: Duration = Duration::from_secs(5);
const CAPTURE_LIMIT: u64 = 8 * 1024 * 1024;

fn capture(reader: impl Read + Send + 'static) -> mpsc::Receiver<io::Result<Vec<u8>>> {
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        let mut bytes = Vec::new();
        let result = reader.take(CAPTURE_LIMIT + 1).read_to_end(&mut bytes);
        let _ = sender.send(result.map(|_| bytes));
    });
    receiver
}

fn collect(
    receiver: mpsc::Receiver<io::Result<Vec<u8>>>,
    deadline: Instant,
    command: &str,
) -> Result<Vec<u8>, String> {
    let bytes = receiver
        .recv_timeout(deadline.saturating_duration_since(Instant::now()))
        .map_err(|_| format!("{command} timed out"))?
        .map_err(|error| format!("{command}: {error}"))?;
    if bytes.len() as u64 > CAPTURE_LIMIT {
        return Err(format!("{command}: output exceeds capture limit"));
    }
    Ok(bytes)
}

fn output(command: &str, args: &[&str]) -> Result<Output, String> {
    let mut child = Command::new(command)
        .args(args)
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("{command}: {error}"))?;
    let stdout = capture(child.stdout.take().expect("piped stdout"));
    let stderr = capture(child.stderr.take().expect("piped stderr"));
    let deadline = Instant::now() + COMMAND_TIMEOUT;
    let status = loop {
        if let Some(status) = child
            .try_wait()
            .map_err(|error| format!("{command}: {error}"))?
        {
            break status;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("{command} timed out"));
        }
        thread::sleep(Duration::from_millis(5));
    };
    let stdout = collect(stdout, deadline, command)?;
    let stderr = collect(stderr, deadline, command)?;
    Ok(Output {
        status,
        stdout,
        stderr,
    })
}

fn checked_output(command: &str, result: Output) -> Result<Vec<u8>, String> {
    if result.status.success() {
        Ok(result.stdout)
    } else {
        Err(format!(
            "{command} {}: {}",
            result.status,
            String::from_utf8_lossy(&result.stderr).trim_end(),
        ))
    }
}

fn parse_processes(text: &str) -> Vec<ProcessIdentity> {
    static PROCESS: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^\s*([0-9]+)\s+([0-9]+)\s+(.{24})\s+(.+?)\s*$").unwrap());
    text.lines()
        .filter_map(|line| {
            let matched = PROCESS.captures(line)?;
            Some(ProcessIdentity {
                pid: matched[1].parse().ok()?,
                parent_pid: matched[2].parse().ok()?,
                started_at: matched[3].into(),
                command: matched[4].into(),
            })
        })
        .collect()
}

fn endpoint(pid: u32, value: &str, ipv6: bool) -> Option<Listener> {
    let (address, port) = value.rsplit_once(':')?;
    if address.is_empty() || !port.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let port = port.parse().ok()?;
    if port == 0 {
        return None;
    }
    let address = if ipv6 && address == "*" {
        "::"
    } else {
        address.trim_start_matches('[').trim_end_matches(']')
    };
    Some(Listener {
        pid,
        address: address.into(),
        port,
    })
}

fn parse_lsof(text: &str) -> Vec<Listener> {
    let mut pid = 0;
    let mut ipv6 = false;
    text.lines()
        .filter_map(|line| {
            if let Some(found) = line.strip_prefix('p').and_then(parse_pid) {
                pid = found;
                ipv6 = false;
            }
            if line.starts_with('t') {
                ipv6 = line == "tIPv6";
            }
            line.strip_prefix('n')
                .filter(|_| pid > 0)
                .and_then(|value| endpoint(pid, value, ipv6))
        })
        .collect()
}

fn parse_pid(value: &str) -> Option<u32> {
    if value.bytes().all(|byte| byte.is_ascii_digit()) {
        value.parse().ok()
    } else {
        None
    }
}

#[cfg(target_os = "linux")]
fn parse_ss(text: &str, ipv6: bool) -> Vec<Listener> {
    static PID: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"pid=([0-9]+)").unwrap());
    let mut listeners = Vec::new();
    for line in text.lines() {
        let Some(local) = line.split_whitespace().nth(3) else {
            continue;
        };
        listeners.extend(
            PID.captures_iter(line)
                .filter_map(|matched| endpoint(matched[1].parse().ok()?, local, ipv6)),
        );
    }
    listeners
}

#[cfg(any(target_os = "macos", test))]
fn parse_process_folders(text: &str) -> HashMap<u32, String> {
    let mut pid = 0;
    let mut folders = HashMap::new();
    for line in text.lines() {
        if let Some(found) = line.strip_prefix('p').and_then(parse_pid) {
            pid = found;
        } else if let Some(path) = line
            .strip_prefix('n')
            .filter(|path| pid > 0 && path.starts_with('/'))
        {
            folders.insert(pid, path.into());
        }
    }
    folders
}

#[cfg(any(target_os = "macos", test))]
fn parse_process_owners(text: &str) -> HashMap<u32, String> {
    text.lines()
        .filter_map(|line| {
            let mut fields = line.split_whitespace();
            let pid = fields.next()?.parse().ok()?;
            // ps -E writes the environment after any arguments that look like variables.
            let owner = fields.rev().find_map(|field| {
                field
                    .strip_prefix(OWNER_PREFIX)
                    .filter(|owner| !owner.is_empty())
            })?;
            Some((pid, owner.into()))
        })
        .collect()
}

pub(super) fn snapshot() -> Result<ProcessSnapshot, String> {
    #[cfg(target_os = "linux")]
    if let Ok(result) = ss_snapshot() {
        return Ok(result);
    }
    let result = output("lsof", &["-nP", "-a", "-iTCP", "-sTCP:LISTEN", "-Fptn"])?;
    let listeners = if result.status.code() == Some(1) && result.stderr.is_empty() {
        Vec::new()
    } else {
        parse_lsof(&String::from_utf8_lossy(&checked_output("lsof", result)?))
    };
    Ok(ProcessSnapshot {
        processes: process_snapshot()?,
        listeners,
    })
}

#[cfg(target_os = "linux")]
fn ss_snapshot() -> Result<ProcessSnapshot, String> {
    fn listeners(family: &str) -> Result<Vec<Listener>, String> {
        let stdout = checked_output("ss", output("ss", &["-H", "-ltnp", family])?)?;
        Ok(parse_ss(&String::from_utf8_lossy(&stdout), family == "-6"))
    }
    let (ipv4, ipv6) = thread::scope(|scope| {
        let ipv6 = scope.spawn(|| listeners("-6"));
        let ipv4 = listeners("-4");
        (ipv4, ipv6.join().expect("listener scan panicked"))
    });
    let mut listeners = ipv4?;
    listeners.extend(ipv6?);
    Ok(ProcessSnapshot {
        processes: process_snapshot()?,
        listeners,
    })
}

fn process_snapshot() -> Result<Vec<ProcessIdentity>, String> {
    let stdout = checked_output("ps", output("ps", &["-axo", "pid=,ppid=,lstart=,comm="])?)?;
    Ok(parse_processes(&String::from_utf8_lossy(&stdout)))
}

#[cfg(target_os = "linux")]
pub(super) fn cwd(pids: impl Iterator<Item = u32>) -> HashMap<u32, String> {
    pids.filter_map(|pid| {
        let folder = std::fs::read_link(format!("/proc/{pid}/cwd")).ok()?;
        Some((pid, folder.to_string_lossy().into_owned()))
    })
    .collect()
}

#[cfg(target_os = "linux")]
pub(super) fn owners(pids: impl Iterator<Item = u32>) -> HashMap<u32, String> {
    pids.filter_map(|pid| {
        let environ = std::fs::read(format!("/proc/{pid}/environ")).ok()?;
        let owner = environ
            .split(|byte| *byte == 0)
            .find_map(|field| field.strip_prefix(OWNER_PREFIX.as_bytes()))?;
        (!owner.is_empty()).then(|| (pid, String::from_utf8_lossy(owner).into_owned()))
    })
    .collect()
}

#[cfg(target_os = "macos")]
fn pid_list(pids: impl Iterator<Item = u32>) -> String {
    pids.map(|pid| pid.to_string())
        .collect::<Vec<_>>()
        .join(",")
}

#[cfg(target_os = "macos")]
pub(super) fn cwd(pids: impl Iterator<Item = u32>) -> HashMap<u32, String> {
    let list = pid_list(pids);
    if list.is_empty() {
        return HashMap::new();
    }
    output("lsof", &["-a", "-d", "cwd", "-Fpn", "-p", &list])
        .and_then(|result| checked_output("lsof", result))
        .map(|stdout| parse_process_folders(&String::from_utf8_lossy(&stdout)))
        .unwrap_or_default()
}

#[cfg(target_os = "macos")]
pub(super) fn owners(pids: impl Iterator<Item = u32>) -> HashMap<u32, String> {
    let list = pid_list(pids);
    if list.is_empty() {
        return HashMap::new();
    }
    // A disappearing PID makes ps return 1 while still printing the other processes.
    output("ps", &["-E", "-ww", "-o", "pid=,command=", "-p", &list])
        .map(|result| parse_process_owners(&String::from_utf8_lossy(&result.stdout)))
        .unwrap_or_default()
}

pub(super) fn stop(identity: &ProcessIdentity) -> Result<(), String> {
    let pid = libc::pid_t::try_from(identity.pid).map_err(|_| "port-process-changed")?;
    if pid <= 0 {
        return Err("port-process-changed".into());
    }
    // A positive PID signals only the verified listener, even when it belongs to a PTY group.
    if unsafe { libc::kill(pid, libc::SIGTERM) } == -1 {
        return Err(format!("kill: {}", io::Error::last_os_error()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_start_times_and_commands_with_spaces() {
        let processes =
            parse_processes(" 120 110 Mon Oct  5 10:15:30 2026 /Program Files/node\nmalformed");
        assert_eq!(
            processes,
            vec![ProcessIdentity {
                pid: 120,
                parent_pid: 110,
                started_at: "Mon Oct  5 10:15:30 2026".into(),
                command: "/Program Files/node".into()
            }]
        );
    }

    #[test]
    fn reads_lsof_addresses_and_skips_unusable_endpoints() {
        let rows = parse_lsof(
            "p120\nf20\nn127.0.0.1:3000\ntIPv6\nn[::1]:3000\nn*:3000\np200\nn*:8080\nninvalid\nn[::1]:65536",
        );
        assert_eq!(
            rows.into_iter()
                .map(|row| (row.pid, row.address, row.port))
                .collect::<Vec<_>>(),
            vec![
                (120, "127.0.0.1".into(), 3000),
                (120, "::1".into(), 3000),
                (120, "::".into(), 3000),
                (200, "*".into(), 8080)
            ]
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn reads_shared_linux_listeners_and_excludes_sockets_with_no_pid() {
        let rows = parse_ss(
            "LISTEN 0 511 *:3000 *:* users:((\"node\",pid=120,fd=20),(\"node\",pid=121,fd=20))\nLISTEN 0 511 *:8080 *:*",
            true,
        );
        assert_eq!(
            rows,
            vec![
                Listener {
                    pid: 120,
                    address: "::".into(),
                    port: 3000
                },
                Listener {
                    pid: 121,
                    address: "::".into(),
                    port: 3000
                }
            ]
        );
    }

    #[test]
    fn reads_the_actual_owner_and_working_directory_on_macos() {
        let owners = parse_process_owners(
            "  120 node CONCLAVE_OWNER=fake CONCLAVE_OWNER=terminal:actual HOME=/Users/me\n 200 node",
        );
        assert_eq!(owners, HashMap::from([(120, "terminal:actual".into())]));
        let folders = parse_process_folders("p120\nfcwd\nn/project with spaces\np200\nn/another");
        assert_eq!(
            folders,
            HashMap::from([
                (120, "/project with spaces".into()),
                (200, "/another".into())
            ])
        );
    }
}
