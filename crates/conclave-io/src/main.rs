mod digest;
mod scan;

use serde::{Serialize, de::DeserializeOwned};
use std::error::Error;
use std::io::{self, BufWriter, Write};
use std::process::ExitCode;

fn main() -> ExitCode {
    if let Err(error) = run() {
        eprintln!("conclave-io: {error}");
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

fn run() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    match args.as_slice() {
        [command] if command == "scan-files" => write_response(&scan::scan(read_request()?)),
        [command] if command == "hash-file" => write_response(&digest::file(read_request()?)?),
        [command] if command == "hash-dir" => write_response(&digest::directory(read_request()?)?),
        _ => Err("usage: conclave-io <scan-files|hash-file|hash-dir>".into()),
    }
}

fn read_request<T: DeserializeOwned>() -> Result<T, serde_json::Error> {
    serde_json::from_reader(io::stdin().lock())
}

fn write_response(value: &impl Serialize) -> Result<(), Box<dyn Error>> {
    let mut output = BufWriter::new(io::stdout().lock());
    serde_json::to_writer(&mut output, value)?;
    output.write_all(b"\n")?;
    output.flush()?;
    Ok(())
}
