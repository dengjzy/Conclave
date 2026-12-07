mod awake;
mod endpoint;
mod host;
mod launch;
mod output;
mod ports;
mod process;
mod wire;

use crate::endpoint::Endpoint;
use crate::host::{Disconnect, Frame, Host};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, mpsc};
use std::time::Duration;

fn serve<R, W>(host: Arc<Host>, id: u64, reader: R, mut writer: W, disconnect: Disconnect)
where
    R: Read + Send + 'static,
    W: Write + Send + 'static,
{
    let (tx, rx) = mpsc::sync_channel::<Frame>(1024);
    host.add_client(id, tx.clone(), Arc::clone(&disconnect));
    let write_host = Arc::clone(&host);
    std::thread::spawn(move || {
        for bytes in rx {
            if writer.write_all(&bytes).is_err() {
                break;
            }
        }
        write_host.remove_client(id);
        disconnect();
    });
    std::thread::spawn(move || {
        let mut reader = BufReader::new(reader);
        let mut bytes = Vec::new();
        loop {
            bytes.clear();
            match reader.read_until(b'\n', &mut bytes) {
                Ok(n) if n > 0 && bytes.last() == Some(&b'\n') => {
                    if let Ok(request) =
                        serde_json::from_str::<wire::Request>(&String::from_utf8_lossy(&bytes))
                    {
                        host.dispatch(tx.clone(), request);
                    }
                }
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                _ => break,
            }
        }
        host.remove_client(id);
    });
}

fn run() -> io::Result<()> {
    launch::clear_electron_flag();
    let home = endpoint::home()?;
    let reuse = std::env::args_os().any(|arg| arg == "--reuse-existing");
    let Some(endpoint) = Endpoint::claim(&home, reuse)? else {
        println!("[conclave-daemon] reusing existing daemon");
        return Ok(());
    };
    let stopping = Arc::new(AtomicBool::new(false));
    let signal = Arc::clone(&stopping);
    ctrlc::set_handler(move || signal.store(true, Ordering::Release)).map_err(io::Error::other)?;
    let host = Arc::new(Host::default());
    println!(
        "[conclave-daemon] listening on {} (Rust)",
        endpoint.path.display()
    );
    let mut id = 0;
    let result = loop {
        if stopping.load(Ordering::Acquire) || host.tick() {
            break Ok(());
        }
        match endpoint.accept() {
            Ok(stream) => {
                id += 1;
                let stream = Arc::new(stream);
                serve(
                    Arc::clone(&host),
                    id,
                    ArcStream(Arc::clone(&stream)),
                    ArcStream(Arc::clone(&stream)),
                    Arc::new(move || endpoint::disconnect(&stream)),
                );
            }
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(20))
            }
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::Interrupted
                        | io::ErrorKind::ConnectionAborted
                        | io::ErrorKind::ConnectionReset
                        | io::ErrorKind::BrokenPipe
                ) => {}
            Err(error) => break Err(error),
        }
    };
    host.shutdown();
    result
}

struct ArcStream<T>(Arc<T>);
impl<T> Read for ArcStream<T>
where
    for<'a> &'a T: Read,
{
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.0.as_ref().read(buf)
    }
}
impl<T> Write for ArcStream<T>
where
    for<'a> &'a T: Write,
{
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0.as_ref().write(buf)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.0.as_ref().flush()
    }
}

fn main() {
    if let Err(error) = run() {
        eprintln!("[conclave-daemon] {error}");
        std::process::exit(1);
    }
}
