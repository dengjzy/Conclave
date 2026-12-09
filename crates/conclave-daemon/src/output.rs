use std::collections::VecDeque;
use std::io::{self, Read};

pub struct Output {
    chunks: VecDeque<(String, usize)>,
    size: usize,
    end: u64,
    limit: usize,
}

impl Output {
    pub fn new(limit: usize) -> Self {
        Self {
            chunks: VecDeque::new(),
            size: 0,
            end: 0,
            limit,
        }
    }

    pub fn append(&mut self, text: &str) -> u64 {
        let offset = self.end;
        let units = text.encode_utf16().count();
        self.end += units as u64;
        if units == 0 {
            return offset;
        }
        self.size += units;
        self.chunks.push_back((text.to_owned(), units));
        while self.size > self.limit {
            let excess = self.size - self.limit;
            let (front, units) = self.chunks.front_mut().expect("nonempty output");
            if *units <= excess {
                self.size -= *units;
                self.chunks.pop_front();
                continue;
            }
            // Count wire units, but drain whole code points so the byte cut is a char boundary.
            let mut removed = 0;
            let mut bytes = 0;
            for ch in front.chars() {
                if removed >= excess {
                    break;
                }
                removed += ch.len_utf16();
                bytes += ch.len_utf8();
            }
            front.drain(..bytes);
            *units -= removed;
            self.size -= removed;
            if *units == 0 {
                self.chunks.pop_front();
            }
        }
        offset
    }

    pub fn snapshot(&self) -> (String, u64, u64) {
        let text = self
            .chunks
            .iter()
            .map(|(chunk, _)| chunk.as_str())
            .collect();
        (text, self.end - self.size as u64, self.end)
    }
}

pub fn decode(mut reader: impl Read, mut output: impl FnMut(&str)) {
    let mut bytes = [0; 8192];
    let mut prefix = 0;
    loop {
        let n = match reader.read(&mut bytes[prefix..]) {
            Ok(0) => break,
            Ok(n) => n,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        };
        let mut start = 0;
        let end = prefix + n;
        prefix = 0;
        while start < end {
            match std::str::from_utf8(&bytes[start..end]) {
                Ok(text) => {
                    output(text);
                    break;
                }
                Err(error) => {
                    let valid = error.valid_up_to();
                    if valid != 0 {
                        output(
                            std::str::from_utf8(&bytes[start..start + valid])
                                .expect("valid UTF-8 prefix"),
                        );
                    }
                    start += valid;
                    match error.error_len() {
                        Some(len) => {
                            output("\u{fffd}");
                            start += len;
                        }
                        None => {
                            bytes.copy_within(start..end, 0);
                            prefix = end - start;
                            break;
                        }
                    }
                }
            }
        }
    }
    if prefix > 0 {
        output("\u{fffd}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offsets_and_truncation_count_utf16_units() {
        let mut output = Output::new(5);
        assert_eq!(output.append("中🙂"), 0);
        assert_eq!(output.append("好🙂界"), 3);
        assert_eq!(output.snapshot(), ("好🙂界".into(), 3, 7));
        let mut tail = Output::new(1);
        tail.append("🙂");
        assert_eq!(tail.snapshot(), (String::new(), 2, 2));
    }

    #[test]
    fn truncated_tail_keeps_chinese_and_emoji_whole() {
        let mut output = Output::new(5);
        assert_eq!(output.append("头🙂"), 0);
        assert_eq!(output.append("中🚀尾"), 3);
        // A five-unit tail would start in the middle of the first emoji.
        assert_eq!(output.snapshot(), ("中🚀尾".into(), 3, 7));
        assert_eq!(output.append("界"), 7);
        assert_eq!(output.snapshot(), ("中🚀尾界".into(), 3, 8));
        assert_eq!(output.append("末"), 8);
        assert_eq!(output.snapshot(), ("🚀尾界末".into(), 4, 9));
    }

    #[test]
    fn decodes_split_utf8_and_incomplete_tail() {
        struct Bytes<'a>(&'a [u8]);
        impl Read for Bytes<'_> {
            fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
                self.0.read(&mut buf[..1])
            }
        }
        let mut result = String::new();
        decode(Bytes(b"\xe4\xb8\xad\xf0\x9f\x99\x82\xff\xe4\xb8"), |text| {
            result.push_str(text)
        });
        assert_eq!(result, "中🙂��");
    }
}
