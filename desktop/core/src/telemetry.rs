use fs2::FileExt;
use serde::Serialize;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_FILE_BYTES: u64 = 1024 * 1024;
const ARCHIVED_FILES: usize = 4;

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Event {
    Started,
    Stopped,
    PlaybackPlaying,
    PlaybackPaused,
    PlaybackEnded,
    PlaybackError,
    CaptureStarted,
    CaptureStopped,
    CaptureUnavailable,
    CaptureError,
    DesktopWarning,
    DesktopError,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Metric {
    DomReadyMs,
}

#[derive(Serialize)]
struct Record<'a> {
    timestamp_unix_ms: u128,
    #[serde(skip_serializing_if = "Option::is_none")]
    event: Option<Event>,
    #[serde(skip_serializing_if = "Option::is_none")]
    metric: Option<Metric>,
    #[serde(skip_serializing_if = "Option::is_none")]
    value: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    app_version: Option<&'a str>,
}

#[derive(Debug)]
pub struct Log {
    directory: PathBuf,
    max_file_bytes: u64,
    archived_files: usize,
}

impl Log {
    pub fn new(install_directory: &Path) -> io::Result<Self> {
        Self::with_limits(install_directory, MAX_FILE_BYTES, ARCHIVED_FILES)
    }

    pub fn with_limits(
        install_directory: &Path,
        max_file_bytes: u64,
        archived_files: usize,
    ) -> io::Result<Self> {
        if max_file_bytes == 0 || archived_files == 0 {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "invalid log limits"));
        }
        let directory = install_directory.join("logs");
        fs::create_dir_all(&directory)?;
        let log = Self { directory, max_file_bytes, archived_files };
        log.lock_file()?;
        Ok(log)
    }

    fn lock_file(&self) -> io::Result<File> {
        OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .truncate(false)
            .open(self.directory.join("desktop.lock"))
    }

    fn archive(&self, index: usize) -> PathBuf {
        self.directory.join(format!("desktop.{index}.jsonl"))
    }

    pub fn write(&self, event: Event) -> io::Result<()> {
        self.write_record(Some(event), None, None, None)
    }

    pub fn write_started(&self, app_version: &str) -> io::Result<()> {
        self.write_record(Some(Event::Started), None, None, Some(app_version))
    }

    pub fn write_metric(&self, metric: Metric, value: u64) -> io::Result<()> {
        self.write_record(None, Some(metric), Some(value), None)
    }

    fn write_record(&self, event: Option<Event>, metric: Option<Metric>, value: Option<u64>, app_version: Option<&str>) -> io::Result<()> {
        let timestamp_unix_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(io::Error::other)?
            .as_millis();
        let mut bytes = serde_json::to_vec(&Record { timestamp_unix_ms, event, metric, value, app_version })?;
        bytes.push(b'\n');
        if bytes.len() as u64 > self.max_file_bytes {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "log record exceeds file limit"));
        }

        let lock = self.lock_file()?;
        lock.lock_exclusive()?;
        let path = self.directory.join("desktop.jsonl");
        let existing_size = match fs::metadata(&path) {
            Ok(metadata) => metadata.len(),
            Err(error) if error.kind() == io::ErrorKind::NotFound => 0,
            Err(error) => return Err(error),
        };
        if existing_size + bytes.len() as u64 > self.max_file_bytes {
            let oldest = self.archive(self.archived_files);
            match fs::remove_file(oldest) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
            for index in (1..self.archived_files).rev() {
                match fs::rename(self.archive(index), self.archive(index + 1)) {
                    Ok(()) => {}
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                    Err(error) => return Err(error),
                }
            }
            fs::rename(&path, self.archive(1))?;
        }
        let mut file = OpenOptions::new().create(true).append(true).open(path)?;
        file.write_all(&bytes)?;
        file.flush()?;
        Ok(())
    }
}
