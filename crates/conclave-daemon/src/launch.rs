use serde::Deserialize;
use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

#[cfg(windows)]
#[path = "windows_shim.rs"]
mod windows_shim;

pub const PROCESS_OWNER_ENV: &str = "CONCLAVE_OWNER";
const ELECTRON_FLAG: &str = "ELECTRON_RUN_AS_NODE";

type Environment = BTreeMap<OsString, OsString>;

#[derive(Deserialize)]
pub struct Launch {
    #[serde(default, deserialize_with = "crate::wire::optional")]
    pub agent: Option<crate::wire::Agent>,
    pub command: String,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub env: BTreeMap<String, String>,
    #[serde(default, rename = "unsetEnv")]
    pub unset_env: Vec<String>,
}

pub struct Plan {
    pub file: PathBuf,
    pub args: Vec<OsString>,
    pub cwd: PathBuf,
    pub env: Environment,
}

fn key(name: &OsStr) -> OsString {
    if cfg!(windows) {
        name.to_ascii_uppercase()
    } else {
        name.into()
    }
}

fn executable(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        std::ffi::CString::new(path.as_os_str().as_bytes()).is_ok_and(|file| {
            // access tests the same identity Node's fs.access uses.
            unsafe { libc::access(file.as_ptr(), libc::X_OK) == 0 }
        })
    }
    #[cfg(windows)]
    true
}

fn commands(command: &str, env: &Environment) -> Vec<OsString> {
    if !cfg!(windows) {
        return vec![command.into()];
    }
    let raw = env
        .get(OsStr::new("PATHEXT"))
        .and_then(|value| value.to_str())
        .filter(|text| !text.is_empty());
    let extensions: Vec<_> = raw
        .unwrap_or(".COM;.EXE;.BAT;.CMD")
        .split(';')
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| s.starts_with('.'))
        .collect();
    if extensions.iter().any(|ext| {
        command.to_ascii_lowercase().ends_with(ext)
            && Path::new(command)
                .extension()
                .is_some_and(|suffix| suffix.eq_ignore_ascii_case(&ext[1..]))
    }) {
        return vec![command.into()];
    }
    extensions
        .into_iter()
        .map(|ext| format!("{command}{ext}").into())
        .collect()
}

fn resolve(command: &str, cwd: &Path, env: &Environment) -> Option<PathBuf> {
    let names = commands(command, env);
    if command.contains('/') || (cfg!(windows) && command.contains('\\')) {
        return names
            .iter()
            .map(|name| cwd.join(name))
            .find(|path| executable(path));
    }
    let paths = env.get(OsStr::new("PATH"))?;
    for dir in std::env::split_paths(paths).filter(|dir| !dir.as_os_str().is_empty()) {
        for name in &names {
            let file = dir.join(name);
            if executable(&file) {
                return std::path::absolute(file).ok();
            }
        }
    }
    None
}

impl Launch {
    pub fn plan(self, pty: bool) -> Result<Plan, String> {
        let mut env: Environment = std::env::vars_os()
            .map(|(name, value)| (key(&name), value))
            .collect();
        env.extend(
            self.env
                .into_iter()
                .map(|(name, value)| (key(OsStr::new(&name)), value.into())),
        );
        for name in self.unset_env {
            env.remove(&key(OsStr::new(&name)));
        }
        let cwd = if self.cwd.as_os_str().is_empty() {
            std::env::current_dir()
        } else {
            std::path::absolute(&self.cwd)
        }
        .map_err(|err| err.to_string())?;
        if pty {
            env.insert("TERM".into(), "xterm-256color".into());
            #[cfg(unix)]
            env.insert(
                "PWD".into(),
                if self.cwd.as_os_str().is_empty() {
                    cwd.as_os_str()
                } else {
                    self.cwd.as_os_str()
                }
                .into(),
            );
        }
        let file = resolve(&self.command, &cwd, &env).ok_or("command-not-found")?;
        let plan = Plan {
            file,
            args: self.args.into_iter().map(Into::into).collect(),
            cwd,
            env,
        };
        #[cfg(windows)]
        return windows_shim::expand(plan);
        #[cfg(unix)]
        Ok(plan)
    }
}

pub fn clear_electron_flag() {
    // Startup does this before any thread can read the inherited environment.
    unsafe { std::env::remove_var(ELECTRON_FLAG) };
}
