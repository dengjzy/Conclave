use crate::wire::VERSION;
use sha2::{Digest, Sha256};
use std::io;
use std::path::{Path, PathBuf};

#[cfg(unix)]
#[path = "unix_endpoint.rs"]
mod platform;
#[cfg(windows)]
#[path = "windows_endpoint.rs"]
mod platform;
pub use platform::{Endpoint, disconnect};

pub fn home() -> io::Result<PathBuf> {
    if let Some(home) = std::env::var_os("CONCLAVE_HOME").filter(|value| !value.is_empty()) {
        let path = std::path::absolute(home)?;
        let mut normalized = PathBuf::new();
        for part in path.components() {
            if part == std::path::Component::ParentDir {
                normalized.pop();
            } else {
                normalized.push(part);
            }
        }
        return Ok(normalized);
    }
    std::env::home_dir()
        .map(|path| path.join(".conclave"))
        .ok_or_else(|| io::Error::other("home directory unavailable"))
}

fn socket_path(home: &Path) -> PathBuf {
    let name = format!("daemon-v{VERSION}");
    let hash = Sha256::digest(home.to_string_lossy().as_bytes());
    let suffix = format!("{hash:x}");
    let suffix = &suffix[..12];
    #[cfg(windows)]
    return format!(r"\\.\pipe\conclave-{name}-{suffix}").into();
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        let local = home.join(format!("{name}.sock"));
        if local.as_os_str().as_bytes().len() <= 100 {
            return local;
        }
        let temp = ["TMPDIR", "TMP", "TEMP"]
            .into_iter()
            .find_map(|name| std::env::var_os(name).filter(|value| !value.is_empty()))
            .map_or_else(|| PathBuf::from("/tmp"), PathBuf::from);
        temp.join(format!("conclave-{name}-{suffix}.sock"))
    }
}
