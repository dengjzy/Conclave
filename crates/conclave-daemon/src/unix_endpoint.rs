use super::{VERSION, socket_path};
use socket2::{Domain, SockAddr, Socket, Type};
use std::fs::{self, File, Metadata, OpenOptions};
use std::io;
use std::net::Shutdown;
use std::os::fd::AsRawFd;
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub struct Endpoint {
    pub path: PathBuf,
    listener: UnixListener,
    bound: Metadata,
    _lock: File,
}

impl Endpoint {
    pub fn claim(home: &Path, reuse: bool) -> io::Result<Option<Self>> {
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(home)?;
        let path = socket_path(home);
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(home.join(format!(".daemon-v{VERSION}.lock")))?;
        if !lock.metadata()?.is_file() {
            return Err(io::Error::other("daemon lock is not a regular file"));
        }
        // Serialize cooperating native launchers across probe, unlink and bind.
        if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            if probe(&path).is_ok() {
                return live(&path, reuse);
            }
            return Err(uncertain(&path));
        }
        let prior = fs::symlink_metadata(&path).ok();
        match probe(&path) {
            Ok(()) => return live(&path, reuse),
            Err(error) if error.kind() == io::ErrorKind::NotFound && prior.is_none() => {}
            Err(error) if error.kind() == io::ErrorKind::ConnectionRefused => {
                let prior = prior
                    .filter(|metadata| metadata.file_type().is_socket())
                    .ok_or_else(|| uncertain(&path))?;
                if !same_socket(&path, &prior) {
                    return Err(uncertain(&path));
                }
                fs::remove_file(&path)?;
            }
            Err(_) => return Err(uncertain(&path)),
        }
        // The short-lived umask prevents a permissive socket even before chmod, including in /tmp.
        // This runs at startup, before any additional threads.
        let mask = unsafe { libc::umask(0o077) };
        let listener = UnixListener::bind(&path);
        unsafe { libc::umask(mask) };
        let listener = listener?;
        let bound = fs::symlink_metadata(&path)?;
        let endpoint = Self {
            path,
            listener,
            bound,
            _lock: lock,
        };
        fs::set_permissions(&endpoint.path, fs::Permissions::from_mode(0o600))?;
        endpoint.listener.set_nonblocking(true)?;
        Ok(Some(endpoint))
    }

    pub fn accept(&self) -> io::Result<UnixStream> {
        let (stream, _) = self.listener.accept()?;
        // macOS inherits O_NONBLOCK from the listener; the per-client reader expects blocking IO.
        stream
            .set_nonblocking(false)
            .and_then(|()| stream.set_write_timeout(Some(Duration::from_secs(5))))
            // A startup probe may disconnect before we configure its accepted socket.
            .map_err(|error| io::Error::new(io::ErrorKind::ConnectionAborted, error))?;
        Ok(stream)
    }
}

impl Drop for Endpoint {
    fn drop(&mut self) {
        if same_socket(&self.path, &self.bound) {
            let _ = fs::remove_file(&self.path);
        }
    }
}

pub fn disconnect(stream: &UnixStream) {
    let _ = stream.shutdown(Shutdown::Both);
}

fn probe(path: &Path) -> io::Result<()> {
    let socket = Socket::new(Domain::UNIX, Type::STREAM, None)?;
    socket.set_nonblocking(true)?;
    // A full Unix accept backlog returns EAGAIN. It must not be treated as a dead listener.
    socket.connect(&SockAddr::unix(path)?)
}

fn same_socket(path: &Path, original: &Metadata) -> bool {
    fs::symlink_metadata(path).is_ok_and(|actual| {
        actual.file_type().is_socket()
            && actual.ino() == original.ino()
            && actual.dev() == original.dev()
    })
}

fn live(path: &Path, reuse: bool) -> io::Result<Option<Endpoint>> {
    if reuse {
        return Ok(None);
    }
    Err(io::Error::new(
        io::ErrorKind::AddrInUse,
        format!(
            "another Conclave daemon is already serving {}",
            path.display()
        ),
    ))
}

fn uncertain(path: &Path) -> io::Error {
    io::Error::other(format!(
        "cannot tell whether {} is in use; refusing to replace it",
        path.display()
    ))
}
