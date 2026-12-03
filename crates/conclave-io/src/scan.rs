use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::UNIX_EPOCH;

#[derive(Deserialize)]
pub struct ScanRequest {
    pub roots: Vec<ScanRoot>,
}

#[derive(Deserialize)]
pub struct ScanRoot {
    root: String,
    depth: usize,
    suffixes: Vec<String>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    file: String,
    mtime_ms: f64,
    size: u64,
}

#[derive(Serialize)]
pub struct ScanResult {
    roots: Vec<Vec<Candidate>>,
}

pub fn scan(request: ScanRequest) -> ScanResult {
    let count = request.roots.len();
    let next = AtomicUsize::new(0);
    let workers = count.min(
        std::thread::available_parallelism()
            .map_or(1, usize::from)
            .min(8),
    );
    let mut roots: Vec<_> = (0..count).map(|_| Vec::new()).collect();
    std::thread::scope(|scope| {
        let workers: Vec<_> = (0..workers)
            .map(|_| {
                scope.spawn(|| {
                    let mut results = Vec::new();
                    loop {
                        let index = next.fetch_add(1, Ordering::Relaxed);
                        let Some(root) = request.roots.get(index) else {
                            break;
                        };
                        let mut files = Vec::new();
                        walk(
                            Path::new(&root.root),
                            root.depth,
                            &root.suffixes,
                            &mut files,
                        );
                        files.sort_unstable_by(|a, b| a.file.cmp(&b.file));
                        results.push((index, files));
                    }
                    results
                })
            })
            .collect();
        for worker in workers {
            for (index, files) in worker.join().expect("directory scanner worker panicked") {
                roots[index] = files;
            }
        }
    });
    ScanResult { roots }
}

fn walk(dir: &Path, depth: usize, suffixes: &[String], result: &mut Vec<Candidate>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let full = entry.path();
        if depth > 0 && (kind.is_dir() || kind.is_symlink()) {
            walk(&full, depth - 1, suffixes, result);
        }
        let name = entry.file_name();
        let (Some(name), Some(file)) = (name.to_str(), full.to_str()) else {
            continue;
        };
        if kind.is_dir()
            || !suffixes.iter().any(|suffix| {
                name.as_bytes()
                    .get(name.len().saturating_sub(suffix.len())..)
                    .is_some_and(|end| end.eq_ignore_ascii_case(suffix.as_bytes()))
            })
        {
            continue;
        }
        if let Ok(meta) = fs::metadata(&full)
            && meta.is_file()
            && let Ok(mtime) = meta.modified()
        {
            let millis = |value: std::time::Duration| {
                value.as_secs() as f64 * 1000.0 + f64::from(value.subsec_nanos()) / 1e6
            };
            result.push(Candidate {
                file: file.to_owned(),
                size: meta.len(),
                mtime_ms: mtime
                    .duration_since(UNIX_EPOCH)
                    .map_or_else(|e| -millis(e.duration()), millis),
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enumerates_overlapping_roots_by_depth_with_case_and_multibyte_names() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let nested = root.join("nested");
        fs::create_dir_all(nested.join("deeper")).unwrap();
        fs::write(root.join("会话😀.jsonl"), "中").unwrap();
        fs::write(nested.join("session.JSONL.ZST"), "xy").unwrap();
        fs::write(nested.join("skip.jsonl.txt"), "skip").unwrap();
        fs::write(nested.join("deeper/extra.jsonl"), "extra").unwrap();
        let query = |root: &Path, depth| ScanRoot {
            root: root.to_str().unwrap().to_owned(),
            depth,
            suffixes: vec![".jsonl".into(), ".jsonl.zst".into()],
        };
        let result = scan(ScanRequest {
            roots: vec![
                query(root, 1),
                query(&nested, 0),
                query(&root.join("missing"), 8),
            ],
        });
        assert_eq!(
            result.roots[0]
                .iter()
                .map(|file| file.size)
                .collect::<Vec<_>>(),
            [2, 3]
        );
        assert_eq!(result.roots[1], result.roots[0][..1]);
        assert!(result.roots[2].is_empty());
        assert!(result.roots[0][1].file.ends_with("会话😀.jsonl"));
        assert!(result.roots[0][1].mtime_ms > 0.0);
    }

    #[test]
    #[cfg(unix)]
    fn follows_transcript_symlinks_without_recursing_past_the_depth_limit() {
        use std::os::unix::fs::symlink;

        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        fs::write(dir.join("source.jsonl"), "file").unwrap();
        symlink(dir, dir.join("nested")).unwrap();
        symlink(dir.join("source.jsonl"), dir.join("link.jsonl")).unwrap();
        let result = scan(ScanRequest {
            roots: vec![ScanRoot {
                root: dir.to_str().unwrap().into(),
                depth: 1,
                suffixes: vec![".jsonl".into()],
            }],
        });
        assert_eq!(result.roots[0].len(), 4);
        assert!(result.roots[0].iter().all(|file| file.size == 4));
        assert!(
            result.roots[0]
                .iter()
                .all(|file| !file.file.contains("nested/nested"))
        );
    }
}
