use std::{
    fs::File,
    io::{self, BufReader, Read, Seek, SeekFrom},
    path::Path,
};

use anyhow::{Context, Result, ensure};
use csv::{Reader, ReaderBuilder, StringRecord, Terminator, Writer, WriterBuilder};
use serde::{Deserialize, Serialize};

use crate::jobs::Job;

pub const BOM: &[u8] = b"\xef\xbb\xbf";
const SAMPLE_BYTES: u64 = 128 * 1024;

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Delimiter {
    #[default]
    Comma,
    Tab,
    Semicolon,
    Pipe,
}

impl Delimiter {
    pub fn byte(self) -> u8 {
        match self {
            Self::Comma => b',',
            Self::Tab => b'\t',
            Self::Semicolon => b';',
            Self::Pipe => b'|',
        }
    }

    pub fn for_path(path: &Path) -> Self {
        if path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("tsv"))
        {
            Self::Tab
        } else {
            Self::Comma
        }
    }
}

#[derive(Clone, Copy)]
pub struct Dialect {
    pub delimiter: Delimiter,
    pub headers: bool,
    pub bom: bool,
    newline: Terminator,
}

impl Dialect {
    pub fn open(
        path: &Path,
        delimiter: Option<Delimiter>,
        headers: bool,
        job: &Job,
    ) -> Result<(Self, Reader<ValidatedReader>)> {
        let mut file = File::open(path).context("Could not open the dataset")?;
        let len = file.metadata()?.len();
        let mut sample = Vec::new();
        (&mut file).take(SAMPLE_BYTES).read_to_end(&mut sample)?;
        let bom = sample.starts_with(BOM);
        let prefix_len = if bom { BOM.len() } else { 0 };
        let sample = &sample[prefix_len..];
        let delimiter = delimiter
            .unwrap_or_else(|| detect(sample, len > SAMPLE_BYTES, Delimiter::for_path(path)));
        let newline = first_terminator(sample, delimiter.byte());

        // Leave the BOM for csv to strip exactly once and skip it during validation.
        file.seek(SeekFrom::Start(0))?;
        let input = ValidatedReader {
            input: BufReader::new(file),
            delimiter: delimiter.byte(),
            state: Field::Start,
            offset: 0,
            prefix_len: prefix_len as u64,
            job: job.clone(),
        };
        let reader = ReaderBuilder::new()
            .has_headers(false)
            .delimiter(delimiter.byte())
            .from_reader(input);
        Ok((
            Self {
                delimiter,
                headers,
                bom,
                newline,
            },
            reader,
        ))
    }

    pub fn writer<W: io::Write>(self, writer: W) -> Writer<W> {
        // CR and LF inside any field must always be quoted, even for LF output.
        WriterBuilder::new()
            .delimiter(self.delimiter.byte())
            .terminator(self.newline)
            .from_writer(writer)
    }
}

fn detect(sample: &[u8], truncated: bool, fallback: Delimiter) -> Delimiter {
    let candidates = [
        fallback,
        Delimiter::Comma,
        Delimiter::Tab,
        Delimiter::Semicolon,
        Delimiter::Pipe,
    ];
    let mut best = (0, 0, 0);
    let mut result = fallback;
    for candidate in candidates {
        let mut reader = ReaderBuilder::new()
            .has_headers(false)
            .flexible(true)
            .delimiter(candidate.byte())
            .from_reader(sample);
        let mut record = csv::ByteRecord::new();
        let mut widths = std::collections::BTreeMap::new();
        let mut records = 0;
        while records < 32 && reader.read_byte_record(&mut record).unwrap_or(false) {
            if truncated && reader.position().byte() as usize >= sample.len() {
                break;
            }
            *widths.entry(record.len()).or_insert(0) += 1;
            records += 1;
        }
        let score = widths
            .into_iter()
            .filter(|(width, count)| *width > 1 && count * 2 > records)
            .map(|(width, count)| (count * 100 / records, count, width))
            .max()
            .unwrap_or_default();
        if score > best {
            best = score;
            result = candidate;
        }
    }
    result
}

#[derive(Clone, Copy, PartialEq)]
enum Field {
    Start,
    Unquoted,
    Quoted,
    AfterQuote,
}

impl Field {
    fn consume(self, byte: u8, delimiter: u8) -> Option<Self> {
        use Field::*;
        match (self, byte) {
            (Quoted, b'"') => Some(AfterQuote),
            (Quoted, _) => Some(Quoted),
            (Start | AfterQuote, b'"') => Some(Quoted),
            (Unquoted, b'"') => None,
            (_, b'\r' | b'\n') => Some(Start),
            (_, byte) if byte == delimiter => Some(Start),
            (AfterQuote, _) => None,
            _ => Some(Unquoted),
        }
    }
}

fn first_terminator(sample: &[u8], delimiter: u8) -> Terminator {
    let mut state = Field::Start;
    for (index, &byte) in sample.iter().enumerate() {
        if state != Field::Quoted {
            if byte == b'\r' {
                return if sample.get(index + 1) == Some(&b'\n') {
                    Terminator::CRLF
                } else {
                    Terminator::Any(b'\r')
                };
            }
            if byte == b'\n' {
                return Terminator::Any(b'\n');
            }
        }
        state = state.consume(byte, delimiter).unwrap_or(Field::Unquoted);
    }
    Terminator::Any(b'\n')
}

pub struct ValidatedReader {
    input: BufReader<File>,
    delimiter: u8,
    state: Field,
    offset: u64,
    prefix_len: u64,
    job: Job,
}

impl Read for ValidatedReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        if self.job.cancelled() {
            return Err(io::Error::other("Operation cancelled"));
        }
        let count = self.input.read(buf)?;
        for &byte in &buf[..count] {
            self.offset += 1;
            if self.offset <= self.prefix_len {
                continue;
            }
            self.state = self.state.consume(byte, self.delimiter).ok_or_else(|| {
                io::Error::new(
                    io::ErrorKind::InvalidData,
                    format!("Invalid quoting at byte {}", self.offset),
                )
            })?;
        }
        if count == 0 && self.state == Field::Quoted {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Unclosed quoted field at end of file",
            ));
        }
        Ok(count)
    }
}

pub fn first_record(reader: &mut Reader<ValidatedReader>) -> Result<StringRecord> {
    let mut record = StringRecord::new();
    ensure!(
        reader
            .read_record(&mut record)
            .context("Could not read the first record")?,
        "The file has no records"
    );
    Ok(record)
}
