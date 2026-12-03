use serde::Serialize;
use std::time::{Duration, Instant};

const RETRY: Duration = Duration::from_secs(30);
type StartAssertion = fn() -> Result<platform::Assertion, String>;

#[derive(Debug, PartialEq, Eq, Serialize)]
pub(crate) struct AwakeStatus {
    active: bool,
    supported: bool,
    problem: Option<String>,
}

pub(crate) struct AwakeService {
    assertion: Option<platform::Assertion>,
    lease_until: Option<Instant>,
    retry_at: Option<Instant>,
    problem: Option<String>,
    start_assertion: Option<StartAssertion>,
}

impl Default for AwakeService {
    fn default() -> Self {
        Self::new(platform::START)
    }
}

impl AwakeService {
    fn new(start_assertion: Option<StartAssertion>) -> Self {
        Self {
            assertion: None,
            lease_until: None,
            retry_at: None,
            problem: None,
            start_assertion,
        }
    }

    pub(crate) fn set(&mut self, active: bool, lease_ms: u64) -> AwakeStatus {
        self.set_at(active, Duration::from_millis(lease_ms), Instant::now());
        self.status()
    }

    pub(crate) fn status(&self) -> AwakeStatus {
        AwakeStatus {
            active: self.assertion.is_some(),
            supported: self.start_assertion.is_some(),
            problem: if self.start_assertion.is_some() {
                self.problem.clone()
            } else {
                Some(format!("unsupported platform: {}", std::env::consts::OS))
            },
        }
    }

    pub(crate) fn tick(&mut self) {
        self.tick_at(Instant::now());
    }

    pub(crate) fn dispose(&mut self) {
        self.lease_until = None;
        self.retry_at = None;
        self.dispose_assertion();
    }

    fn set_at(&mut self, active: bool, lease: Duration, now: Instant) {
        if active {
            self.lease_until = Some(now + lease);
            self.start(now);
        } else {
            self.dispose();
        }
    }

    fn tick_at(&mut self, now: Instant) {
        let Some(until) = self.lease_until else {
            return;
        };
        if now >= until {
            self.dispose();
            return;
        }
        if let Some(problem) = self
            .assertion
            .as_mut()
            .and_then(platform::Assertion::problem)
        {
            self.dispose_assertion();
            self.failed(now, problem);
        }
        if self.retry_at.is_some_and(|retry| now >= retry) {
            self.retry_at = None;
            self.start(now);
        }
    }

    fn start(&mut self, now: Instant) {
        let Some(start) = self.start_assertion else {
            return;
        };
        if self.assertion.is_none() {
            self.problem = None;
            match start() {
                Ok(assertion) => self.assertion = Some(assertion),
                Err(problem) => self.failed(now, problem),
            }
        }
    }

    fn failed(&mut self, now: Instant, problem: String) {
        self.problem = Some(problem);
        self.retry_at.get_or_insert(now + RETRY);
    }

    fn dispose_assertion(&mut self) {
        if let Some(assertion) = self.assertion.take() {
            assertion.stop();
        }
    }
}

impl Drop for AwakeService {
    fn drop(&mut self) {
        self.dispose();
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
mod platform {
    use std::os::unix::process::ExitStatusExt;
    use std::process::{Child, Command, Stdio};

    pub(super) const START: Option<fn() -> Result<Assertion, String>> = Some(start);

    pub(super) struct Assertion(Child);

    impl Assertion {
        pub(super) fn launch(command: &str, args: &[&str]) -> Result<Self, String> {
            Command::new(command)
                .args(args)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map(Self)
                .map_err(|error| format!("spawn {command}: {error}"))
        }

        pub(super) fn problem(&mut self) -> Option<String> {
            match self.0.try_wait() {
                Ok(Some(status)) => {
                    let reason = status.signal().map(signal_name).unwrap_or_else(|| {
                        status
                            .code()
                            .map(|code| code.to_string())
                            .unwrap_or_else(|| "unknown".into())
                    });
                    Some(format!("awake assertion exited ({reason})"))
                }
                Ok(None) => None,
                Err(error) => Some(error.to_string()),
            }
        }

        pub(super) fn stop(mut self) {
            drop(self.0.stdin.take());
            if matches!(self.0.try_wait(), Ok(None)) {
                let _ = self.0.kill();
            }
            let _ = self.0.wait();
        }
    }

    #[cfg(target_os = "macos")]
    fn start() -> Result<Assertion, String> {
        Assertion::launch("/usr/bin/caffeinate", &["-i", "-s"])
    }

    #[cfg(target_os = "linux")]
    fn start() -> Result<Assertion, String> {
        Assertion::launch(
            "systemd-inhibit",
            &[
                "--what=sleep:handle-lid-switch",
                "--why=Conclave agent is working",
                "--mode=block",
                "cat",
            ],
        )
    }

    fn signal_name(signal: i32) -> String {
        match signal {
            libc::SIGHUP => "SIGHUP".into(),
            libc::SIGINT => "SIGINT".into(),
            libc::SIGQUIT => "SIGQUIT".into(),
            libc::SIGKILL => "SIGKILL".into(),
            libc::SIGPIPE => "SIGPIPE".into(),
            libc::SIGALRM => "SIGALRM".into(),
            libc::SIGTERM => "SIGTERM".into(),
            libc::SIGUSR1 => "SIGUSR1".into(),
            libc::SIGUSR2 => "SIGUSR2".into(),
            signal => format!("signal {signal}"),
        }
    }
}

#[cfg(windows)]
mod platform {
    use std::sync::mpsc::{self, Sender};
    use std::thread::{self, JoinHandle};
    use windows_sys::Win32::System::Power::{
        ES_CONTINUOUS, ES_SYSTEM_REQUIRED, SetThreadExecutionState,
    };

    pub(super) const START: Option<fn() -> Result<Assertion, String>> = Some(start);

    pub(super) struct Assertion {
        release: Sender<()>,
        worker: JoinHandle<()>,
    }

    fn start() -> Result<Assertion, String> {
        let (release, released) = mpsc::channel();
        let (ready, started) = mpsc::sync_channel(0);
        // The same thread must hold and clear the Windows sleep assertion.
        let worker = thread::Builder::new()
            .name("awake-assertion".into())
            .spawn(move || {
                let active =
                    unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) } != 0;
                let _ = ready.send(active);
                if active {
                    let _ = released.recv();
                    unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
                }
            })
            .map_err(|error| error.to_string())?;
        if started.recv() != Ok(true) {
            let _ = worker.join();
            return Err("SetThreadExecutionState failed".into());
        }
        Ok(Assertion { release, worker })
    }

    impl Assertion {
        pub(super) fn problem(&mut self) -> Option<String> {
            self.worker
                .is_finished()
                .then(|| "awake assertion exited (unknown)".into())
        }

        pub(super) fn stop(self) {
            let _ = self.release.send(());
            let _ = self.worker.join();
        }
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
mod platform {
    pub(super) const START: Option<fn() -> Result<Assertion, String>> = None;

    pub(super) enum Assertion {}

    impl Assertion {
        pub(super) fn problem(&mut self) -> Option<String> {
            match *self {}
        }

        pub(super) fn stop(self) {
            match self {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn renews_the_assertion_until_the_replaced_lease_expires() {
        let mut service = AwakeService::new(Some(|| platform::Assertion::launch("/bin/cat", &[])));
        let now = Instant::now();
        service.set_at(true, Duration::from_secs(10), now);
        assert_eq!(
            service.status(),
            AwakeStatus {
                active: true,
                supported: true,
                problem: None
            }
        );
        service.set_at(true, Duration::from_secs(10), now + Duration::from_secs(5));
        service.tick_at(now + Duration::from_secs(10));
        assert!(service.status().active);
        service.tick_at(now + Duration::from_secs(15));
        assert!(!service.status().active);
        assert!(service.retry_at.is_none());
    }

    #[test]
    fn schedules_a_failed_assertion_retry_after_thirty_seconds_and_stops_at_expiry() {
        let mut service = AwakeService::new(Some(|| Err("assertion test failure".into())));
        let now = Instant::now();
        service.set_at(true, Duration::from_secs(32), now);
        assert_eq!(service.retry_at, Some(now + Duration::from_secs(30)));
        assert_eq!(
            service.status().problem.as_deref(),
            Some("assertion test failure")
        );
        service.tick_at(now + Duration::from_secs(29));
        assert_eq!(service.retry_at, Some(now + Duration::from_secs(30)));
        service.tick_at(now + Duration::from_secs(30));
        assert_eq!(service.retry_at, Some(now + Duration::from_secs(60)));
        service.tick_at(now + Duration::from_secs(32));
        assert!(service.retry_at.is_none());
        assert_eq!(
            service.status().problem.as_deref(),
            Some("assertion test failure")
        );
    }
}
