use super::socket_path;
use interprocess::ConnectWaitMode;
use interprocess::local_socket::{
    ConnectOptions, GenericFilePath, Listener, ListenerNonblockingMode, ListenerOptions, Stream,
    prelude::*,
};
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub struct Endpoint {
    pub path: PathBuf,
    listener: Listener,
}

impl Endpoint {
    pub fn claim(home: &Path, reuse: bool) -> io::Result<Option<Self>> {
        std::fs::create_dir_all(home)?;
        let path = socket_path(home);
        let name = path.as_os_str().to_fs_name::<GenericFilePath>()?;
        // The first-instance flag also protects the race between probing and creating the pipe.
        let options = ConnectOptions::new()
            .name(name.clone())
            .wait_mode(ConnectWaitMode::Timeout(Duration::from_secs(1)));
        match options.connect_sync() {
            Ok(_) if reuse => return Ok(None),
            Ok(_) => {
                return Err(io::Error::new(
                    io::ErrorKind::AddrInUse,
                    format!(
                        "another Conclave daemon is already serving {}",
                        path.display()
                    ),
                ));
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => {
                return Err(io::Error::other(format!(
                    "cannot tell whether {} is in use; refusing to replace it",
                    path.display()
                )));
            }
        }
        let listener = ListenerOptions::new()
            .name(name)
            .nonblocking(ListenerNonblockingMode::Accept)
            .create_sync()?;
        Ok(Some(Self { path, listener }))
    }

    pub fn accept(&self) -> io::Result<Stream> {
        self.listener.accept()
    }
}

pub fn disconnect(stream: &Stream) {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::Pipes::DisconnectNamedPipe;
    let Stream::NamedPipe(pipe) = stream;
    // Break a stalled client's connection so core reconnects and reattaches after losing events.
    unsafe {
        DisconnectNamedPipe(pipe.inner().as_raw_handle());
    }
}
