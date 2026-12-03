use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::Path;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileRequest {
    file: String,
    chunk_bytes: Option<u64>,
    expected_sha256: Option<String>,
    expected_chunks: Option<Vec<String>>,
}

#[derive(Serialize)]
pub struct Chunk {
    offset: u64,
    size: u64,
    sha256: String,
}

#[derive(Serialize)]
pub struct FileDigest {
    size: u64,
    sha256: String,
    chunks: Vec<Chunk>,
    matches: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryRequest {
    directory: String,
    expected_sha256: Option<String>,
}

#[derive(Serialize)]
pub struct DirectoryDigest {
    size: u64,
    files: u64,
    sha256: String,
    matches: Option<bool>,
}

pub fn file(request: FileRequest) -> io::Result<FileDigest> {
    if request.chunk_bytes == Some(0)
        || (request.chunk_bytes.is_none() && request.expected_chunks.is_some())
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "invalid chunk size",
        ));
    }
    let (size, sha256, chunks) = hash_file(Path::new(&request.file), request.chunk_bytes)?;
    let file_matches = request
        .expected_sha256
        .map(|expected| expected.eq_ignore_ascii_case(&sha256));
    let chunks_match = request.expected_chunks.map(|expected| {
        expected.len() == chunks.len()
            && expected
                .iter()
                .zip(&chunks)
                .all(|(expected, chunk)| expected.eq_ignore_ascii_case(&chunk.sha256))
    });
    let matches = file_matches
        .or(chunks_match)
        .map(|_| file_matches.unwrap_or(true) && chunks_match.unwrap_or(true));
    Ok(FileDigest {
        size,
        sha256,
        chunks,
        matches,
    })
}

fn hash_file(path: &Path, chunk_bytes: Option<u64>) -> io::Result<(u64, String, Vec<Chunk>)> {
    if !fs::metadata(path)?.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "expected a regular file",
        ));
    }
    let mut file = File::open(path)?;
    let before = file.metadata()?;
    let mut buffer = [0; 64 * 1024];
    let mut hash = Sha256::new();
    let mut chunk = Sha256::new();
    let mut chunks = Vec::new();
    let mut size = 0;
    let mut chunk_start = 0;
    loop {
        let bytes_read = match file.read(&mut buffer) {
            Ok(0) => break,
            Ok(bytes_read) => bytes_read,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        let mut bytes = &buffer[..bytes_read];
        hash.update(bytes);
        if let Some(limit) = chunk_bytes {
            let mut at = size;
            while !bytes.is_empty() {
                let length = (bytes.len() as u64).min(limit - (at - chunk_start)) as usize;
                chunk.update(&bytes[..length]);
                bytes = &bytes[length..];
                at += length as u64;
                if at - chunk_start == limit {
                    chunks.push(Chunk {
                        offset: chunk_start,
                        size: limit,
                        sha256: format!("{:x}", chunk.finalize_reset()),
                    });
                    chunk_start = at;
                }
            }
        }
        size += bytes_read as u64;
    }
    let after = file.metadata()?;
    if before.len() != size || after.len() != size || before.modified()? != after.modified()? {
        return Err(io::Error::other("file changed while hashing"));
    }
    if chunk_bytes.is_some() && size > chunk_start {
        chunks.push(Chunk {
            offset: chunk_start,
            size: size - chunk_start,
            sha256: format!("{:x}", chunk.finalize()),
        });
    }
    Ok((size, format!("{:x}", hash.finalize()), chunks))
}

pub fn directory(request: DirectoryRequest) -> io::Result<DirectoryDigest> {
    let root = Path::new(&request.directory);
    if !fs::symlink_metadata(root)?.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "expected a real directory",
        ));
    }
    let mut hash = Sha256::new_with_prefix(b"conclave-directory-sha256-v1\0");
    let (size, files) = hash_directory(root, "", &mut hash)?;
    let sha256 = format!("{:x}", hash.finalize());
    let matches = request
        .expected_sha256
        .map(|expected| expected.eq_ignore_ascii_case(&sha256));
    Ok(DirectoryDigest {
        size,
        files,
        sha256,
        matches,
    })
}

fn hash_directory(dir: &Path, prefix: &str, hash: &mut Sha256) -> io::Result<(u64, u64)> {
    let mut entries = fs::read_dir(dir)?
        .map(|entry| {
            let entry = entry?;
            let name = entry.file_name().into_string().map_err(|_| {
                io::Error::new(io::ErrorKind::InvalidData, "non-UTF-8 directory entry")
            })?;
            Ok((name, entry))
        })
        .collect::<io::Result<Vec<_>>>()?;
    entries.sort_unstable_by(|(a, _), (b, _)| a.cmp(b));
    let mut size = 0;
    let mut files = 0;
    for (name, entry) in entries {
        let relative = format!("{prefix}{name}");
        let kind = entry.file_type()?;
        if kind.is_dir() {
            hash_entry(hash, b"D", &relative);
            let (sub_bytes, sub_files) =
                hash_directory(&entry.path(), &format!("{relative}/"), hash)?;
            size += sub_bytes;
            files += sub_files;
        } else if kind.is_file() {
            hash_entry(hash, b"F", &relative);
            let (bytes, sha256, _) = hash_file(&entry.path(), None)?;
            hash.update(sha256);
            size += bytes;
            files += 1;
        } else {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("unsupported directory entry: {relative}"),
            ));
        }
    }
    Ok((size, files))
}

fn hash_entry(hash: &mut Sha256, kind: &[u8], relative: &str) {
    hash.update(kind);
    hash.update((relative.len() as u64).to_be_bytes());
    hash.update(relative);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verifies_full_and_chunk_sha256_and_reports_the_short_tail() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("file");
        fs::write(&path, b"abc").unwrap();
        let chunk_hashes = [
            "fb8e20fc2e4c3f248c60c39bd652f3c1347298bb977b8b4d5903b85055620603",
            "2e7d2c03a9507ae265ecf5b5356885a53393a2029d241394997265a1a25aefc6",
        ];
        let expected = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        let request = |expected_chunks: &[&str]| FileRequest {
            file: path.to_str().unwrap().into(),
            chunk_bytes: Some(2),
            expected_sha256: Some(expected.into()),
            expected_chunks: Some(expected_chunks.iter().map(|&s| s.to_owned()).collect()),
        };
        let result = file(request(&chunk_hashes)).unwrap();
        assert_eq!(
            (result.size, result.sha256.as_str(), result.matches),
            (3, expected, Some(true))
        );
        assert_eq!(
            result
                .chunks
                .iter()
                .map(|c| (c.offset, c.size))
                .collect::<Vec<_>>(),
            [(0, 2), (2, 1)]
        );
        assert_eq!(
            file(request(&chunk_hashes[..1])).unwrap().matches,
            Some(false)
        );
    }

    #[test]
    fn makes_chunk_boundaries_independent_of_reads() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("large");
        let bytes = (0_u32..150_000)
            .map(|n| (n % 251) as u8)
            .collect::<Vec<_>>();
        fs::write(&path, &bytes).unwrap();
        let (size, hash, chunks) = hash_file(&path, Some(70_000)).unwrap();
        assert_eq!(size, 150_000);
        assert_eq!(hash, format!("{:x}", Sha256::digest(&bytes)));
        assert_eq!(chunks.len(), 3);
        for (chunk, data) in chunks.iter().zip(bytes.chunks(70_000)) {
            assert_eq!(chunk.sha256, format!("{:x}", Sha256::digest(data)));
        }
    }

    #[test]
    fn hashes_directory_paths_and_contents_independently_of_creation_order() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        for (dir, names) in [(a.path(), ["α", "zero"]), (b.path(), ["zero", "α"])] {
            for name in names {
                fs::write(dir.join(name), name).unwrap();
            }
            fs::create_dir(dir.join("empty")).unwrap();
        }
        let digest = |dir: &Path, expected_sha256| {
            directory(DirectoryRequest {
                directory: dir.to_str().unwrap().into(),
                expected_sha256,
            })
            .unwrap()
        };
        let first = digest(a.path(), None);
        assert_eq!((first.files, first.size), (2, 6));
        assert_eq!(
            digest(b.path(), Some(first.sha256.clone())).matches,
            Some(true)
        );
        fs::rename(b.path().join("empty"), b.path().join("renamed")).unwrap();
        assert_eq!(digest(b.path(), Some(first.sha256)).matches, Some(false));
    }

    #[test]
    #[cfg(unix)]
    fn does_not_hash_directory_symlink_targets() {
        let dir = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(dir.path(), dir.path().join("link")).unwrap();
        let request = DirectoryRequest {
            directory: dir.path().to_str().unwrap().into(),
            expected_sha256: None,
        };
        assert_eq!(
            directory(request).err().unwrap().kind(),
            io::ErrorKind::InvalidInput
        );
    }
}
