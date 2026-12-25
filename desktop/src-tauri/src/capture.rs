use crate::process_target::ProcessTarget;
use std::collections::VecDeque;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
    mpsc,
};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use wasapi::{AudioClient, Direction, SampleType, StreamMode, WaveFormat};
use windows::Win32::Foundation::{
    ERROR_ALREADY_EXISTS, GetLastError, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT,
};
use windows::Win32::System::Com::CoUninitialize;
use windows::Win32::System::Threading::{CreateMutexW, ReleaseMutex, WaitForSingleObject};
use windows::core::w;

const SAMPLE_RATE: usize = 48_000;
const BYTES_PER_FRAME: usize = 8;
const MAX_FRAMES: usize = SAMPLE_RATE;
const START_TIMEOUT: Duration = Duration::from_secs(10);
const READ_TIMEOUT: Duration = Duration::from_secs(30);

struct ReadLease(Mutex<Instant>);

impl ReadLease {
    fn new() -> Self {
        Self(Mutex::new(Instant::now()))
    }

    fn renew(&self) -> Result<(), String> {
        *self
            .0
            .lock()
            .map_err(|error| format!("Could not renew desktop audio capture: {error}"))? =
            Instant::now();
        Ok(())
    }

    fn ensure_active(&self) -> Result<(), String> {
        let last_read = self
            .0
            .lock()
            .map_err(|error| format!("Could not check desktop audio capture: {error}"))?;
        if last_read.elapsed() >= READ_TIMEOUT {
            return Err(
                "Desktop audio capture stopped because the visualizer stopped reading audio."
                    .into(),
            );
        }
        Ok(())
    }
}

#[derive(Default)]
struct Buffer {
    bytes: VecDeque<u8>,
    error: Option<String>,
}

impl Buffer {
    fn push(&mut self, data: &[u8]) -> Result<(), String> {
        if data.len() % BYTES_PER_FRAME != 0 || data.len() > MAX_FRAMES * BYTES_PER_FRAME {
            return Err("The desktop audio packet has an invalid size.".into());
        }
        let overflow = (self.bytes.len() + data.len()).saturating_sub(MAX_FRAMES * BYTES_PER_FRAME);
        self.bytes.drain(..overflow);
        self.bytes.extend(data);
        Ok(())
    }

    fn read(&mut self, max_frames: usize) -> Result<Vec<u8>, String> {
        if let Some(error) = &self.error {
            return Err(error.clone());
        }
        if max_frames == 0 || max_frames > MAX_FRAMES {
            return Err("The requested desktop audio buffer size is invalid.".into());
        }
        let size = self.bytes.len().min(max_frames * BYTES_PER_FRAME);
        Ok(self.bytes.drain(..size).collect())
    }
}

pub struct Capture {
    buffer: Arc<Mutex<Buffer>>,
    stopping: Arc<AtomicBool>,
    lease: Arc<ReadLease>,
    thread: Option<JoinHandle<()>>,
}

impl Capture {
    pub fn start(target: ProcessTarget) -> Result<Self, String> {
        let buffer = Arc::new(Mutex::new(Buffer::default()));
        let stopping = Arc::new(AtomicBool::new(false));
        let lease = Arc::new(ReadLease::new());
        let (ready, result) = mpsc::sync_channel(1);
        let thread_buffer = Arc::clone(&buffer);
        let thread_stopping = Arc::clone(&stopping);
        let thread_lease = Arc::clone(&lease);
        let thread = thread::Builder::new()
            .name("eraudio-capture".into())
            .spawn(move || {
                let result = capture_loop(
                    target,
                    &thread_stopping,
                    &thread_buffer,
                    &thread_lease,
                    &ready,
                );
                if let Err(error) = result {
                    if let Err(send_error) = ready.try_send(Err(error.clone())) {
                        if !matches!(send_error, mpsc::TrySendError::Disconnected(_)) {
                            eprintln!(
                                "Could not report audio capture startup failure: {send_error}"
                            );
                        }
                    }
                    match thread_buffer.lock() {
                        Ok(mut buffer) => {
                            buffer.bytes.clear();
                            buffer.error = Some(error);
                        }
                        Err(error) => eprintln!("Could not report audio capture failure: {error}"),
                    }
                }
            })
            .map_err(|error| format!("Could not start desktop audio capture: {error}"))?;

        match result.recv_timeout(START_TIMEOUT) {
            Ok(Ok(())) => Ok(Self {
                buffer,
                stopping,
                lease,
                thread: Some(thread),
            }),
            Ok(Err(error)) => {
                thread
                    .join()
                    .map_err(|_| "The desktop audio capture thread panicked.".to_string())?;
                Err(error)
            }
            Err(error) => {
                stopping.store(true, Ordering::Release);
                Err(format!("Desktop audio capture did not start: {error}"))
            }
        }
    }

    pub fn read(&self, max_frames: usize) -> Result<Vec<u8>, String> {
        let bytes = self
            .buffer
            .lock()
            .map_err(|error| format!("Could not read desktop audio: {error}"))?
            .read(max_frames)?;
        self.lease.renew()?;
        Ok(bytes)
    }

    pub fn is_finished(&self) -> bool {
        self.thread.as_ref().is_some_and(JoinHandle::is_finished)
    }

    pub fn stop(mut self) -> Result<(), String> {
        self.stopping.store(true, Ordering::Release);
        if let Some(thread) = self.thread.take() {
            thread
                .join()
                .map_err(|_| "The desktop audio capture thread panicked.".to_string())?;
        }
        Ok(())
    }
}

impl Drop for Capture {
    fn drop(&mut self) {
        self.stopping.store(true, Ordering::Release);
    }
}

struct Apartment;

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

struct CaptureLock(OwnedHandle);

impl CaptureLock {
    fn acquire() -> Result<Self, String> {
        let handle = unsafe { CreateMutexW(None, true, w!("Local\\ErAudioDesktopCapture")) }
            .map_err(|error| format!("Could not lock desktop audio capture: {error}"))?;
        let exists = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
        let handle = unsafe { OwnedHandle::from_raw_handle(handle.0) };
        if exists {
            return Err("Desktop audio capture is already in use.".into());
        }
        Ok(Self(handle))
    }
}

impl Drop for CaptureLock {
    fn drop(&mut self) {
        if let Err(error) = unsafe { ReleaseMutex(HANDLE(self.0.as_raw_handle())) } {
            eprintln!("Could not release the desktop audio capture lock: {error}");
        }
    }
}

fn capture_loop(
    target: ProcessTarget,
    stopping: &AtomicBool,
    buffer: &Mutex<Buffer>,
    lease: &ReadLease,
    ready: &mpsc::SyncSender<Result<(), String>>,
) -> Result<(), String> {
    wasapi::initialize_mta()
        .ok()
        .map_err(|error| format!("Could not initialize desktop audio: {error}"))?;
    let _apartment = Apartment;
    let _lock = CaptureLock::acquire()?;
    target.ensure_running()?;
    let mut client = AudioClient::new_application_loopback_client(target.id(), true)
        .map_err(|error| format!("Could not isolate desktop audio: {error}"))?;
    if stopping.load(Ordering::Acquire) {
        return Ok(());
    }
    target.ensure_running()?;
    let format = WaveFormat::new(32, 32, SampleType::Float, SAMPLE_RATE, 2, None);
    client
        .initialize_client(
            &format,
            Direction::Capture,
            StreamMode::EventsShared {
                autoconvert: true,
                buffer_duration_hns: 0,
            },
            None,
        )
        .map_err(|error| format!("Could not configure desktop audio: {error}"))?;
    let event = client
        .set_get_eventhandle()
        .map_err(|error| format!("Could not monitor desktop audio: {error}"))?;
    let source = client
        .get_audiocaptureclient()
        .map_err(|error| format!("Could not read isolated desktop audio: {error}"))?;
    client
        .start_stream()
        .map_err(|error| format!("Could not start isolated desktop audio: {error}"))?;
    lease.renew()?;
    ready
        .send(Ok(()))
        .map_err(|_| "Desktop audio startup was cancelled.".to_string())?;

    while !stopping.load(Ordering::Acquire) {
        lease.ensure_active()?;
        target.ensure_running()?;
        let status = unsafe { WaitForSingleObject(event.as_handle(), 250) };
        if status != WAIT_OBJECT_0 && status != WAIT_TIMEOUT {
            return Err("The desktop audio event could not be monitored.".into());
        }
        for _ in 0..64 {
            if stopping.load(Ordering::Acquire) {
                break;
            }
            target.ensure_running()?;
            let Some(frames) = source
                .get_next_packet_size()
                .map_err(|error| format!("Could not inspect desktop audio: {error}"))?
                .filter(|frames| *frames > 0)
            else {
                break;
            };
            if frames as usize > MAX_FRAMES {
                return Err("The desktop audio packet exceeds the size limit.".into());
            }
            let mut data = vec![0; frames as usize * BYTES_PER_FRAME];
            let (read, _) = source
                .read_from_device(&mut data)
                .map_err(|error| format!("Could not read desktop audio: {error}"))?;
            data.truncate(read as usize * BYTES_PER_FRAME);
            buffer
                .lock()
                .map_err(|error| format!("Could not buffer desktop audio: {error}"))?
                .push(&data)?;
        }
    }
    client
        .stop_stream()
        .map_err(|error| format!("Could not stop desktop audio: {error}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{BYTES_PER_FRAME, Buffer, Capture, MAX_FRAMES, READ_TIMEOUT, ReadLease};
    use crate::process_target::ProcessTarget;
    use std::io::{BufRead, BufReader, Write};
    use std::process::{Child, Command, Stdio};
    use std::sync::mpsc;
    use std::thread;
    use std::time::{Duration, Instant};
    use wasapi::{AudioClient, Direction, SampleType, StreamMode, WaveFormat};

    #[test]
    fn capture_lease_expires_without_reads_and_can_be_renewed() {
        let lease = ReadLease::new();
        assert!(lease.ensure_active().is_ok());
        *lease.0.lock().unwrap() = Instant::now() - READ_TIMEOUT;
        assert!(
            lease
                .ensure_active()
                .unwrap_err()
                .contains("stopped reading")
        );
        lease.renew().unwrap();
        assert!(lease.ensure_active().is_ok());
    }

    #[test]
    fn buffers_complete_frames_and_discards_the_oldest_when_full() {
        let mut buffer = Buffer::default();
        buffer.push(&vec![1; MAX_FRAMES * BYTES_PER_FRAME]).unwrap();
        buffer.push(&[2; BYTES_PER_FRAME]).unwrap();
        assert_eq!(buffer.bytes.len(), MAX_FRAMES * BYTES_PER_FRAME);
        let result = buffer.read(MAX_FRAMES).unwrap();
        assert_eq!(result[0], 1);
        assert_eq!(
            &result[result.len() - BYTES_PER_FRAME..],
            &[2; BYTES_PER_FRAME]
        );
        assert!(buffer.read(1).unwrap().is_empty());
    }

    #[test]
    fn rejects_invalid_packets_and_reports_capture_failures() {
        let mut buffer = Buffer::default();
        assert!(buffer.push(&[0; 3]).is_err());
        assert!(
            buffer
                .push(&vec![0; (MAX_FRAMES + 1) * BYTES_PER_FRAME])
                .is_err()
        );
        assert!(buffer.read(0).is_err());
        assert!(buffer.read(MAX_FRAMES + 1).is_err());
        buffer.error = Some("Capture stopped.".into());
        assert_eq!(buffer.read(1).unwrap_err(), "Capture stopped.");
    }

    #[test]
    #[ignore = "requires a working Windows audio service"]
    fn starts_for_a_verified_child_and_rejects_a_second_capture() {
        let mut child = Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Start-Sleep -Seconds 30",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let result = (|| {
            let first = ProcessTarget::verified_descendant(child.id(), std::process::id())?;
            let second = ProcessTarget::verified_descendant(child.id(), std::process::id())?;
            let capture = Capture::start(first)?;
            let duplicate = Capture::start(second);
            let duplicate_error = match duplicate {
                Ok(other) => {
                    other.stop()?;
                    return Err("A second desktop capture started unexpectedly.".to_string());
                }
                Err(error) => error,
            };
            let bytes = capture.read(480)?;
            capture.stop()?;
            Ok::<_, String>((duplicate_error, bytes.len()))
        })();
        child.kill().unwrap();
        child.wait().unwrap();
        let (error, length) = result.unwrap();
        assert!(error.contains("already in use"), "{error}");
        assert_eq!(length % BYTES_PER_FRAME, 0);
    }

    struct ToneProcess(Child);

    impl ToneProcess {
        fn start(frequency: u32) -> Self {
            let mut child = Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "capture::tests::audio_tone_fixture",
                    "--ignored",
                    "--nocapture",
                ])
                .env("ERAUDIO_TEST_TONE_HZ", frequency.to_string())
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            let output = child.stdout.take().unwrap();
            let child = Self(child);
            let (sender, receiver) = mpsc::channel();
            thread::spawn(move || {
                for line in BufReader::new(output).lines() {
                    match line {
                        Ok(line) if line.contains("ERAUDIO_TONE_READY") => {
                            let _ = sender.send(Ok(()));
                            return;
                        }
                        Ok(_) => {}
                        Err(error) => {
                            let _ = sender.send(Err(error.to_string()));
                            return;
                        }
                    }
                }
                let _ = sender.send(Err("Tone process exited before starting audio.".into()));
            });
            receiver
                .recv_timeout(Duration::from_secs(10))
                .expect("Tone process did not start")
                .expect("Tone process failed");
            child
        }
    }

    impl Drop for ToneProcess {
        fn drop(&mut self) {
            if self.0.try_wait().is_ok_and(|status| status.is_none()) {
                if let Err(error) = self.0.kill() {
                    eprintln!("Could not stop test tone process: {error}");
                }
            }
            if let Err(error) = self.0.wait() {
                eprintln!("Could not wait for test tone process: {error}");
            }
        }
    }

    #[test]
    #[ignore = "fixture for the device-backed process isolation test"]
    fn audio_tone_fixture() {
        let frequency: f64 = std::env::var("ERAUDIO_TEST_TONE_HZ")
            .expect("Tone frequency is required")
            .parse()
            .unwrap();
        wasapi::initialize_mta().ok().unwrap();
        let _apartment = super::Apartment;
        let mut client = AudioClient::new_default_device_client(Direction::Render).unwrap();
        let format = WaveFormat::new(32, 32, SampleType::Float, 48_000, 2, None);
        let period = client.get_device_period().unwrap().0;
        client
            .initialize_client(
                &format,
                Direction::Render,
                StreamMode::EventsShared {
                    autoconvert: true,
                    buffer_duration_hns: period,
                },
                None,
            )
            .unwrap();
        let event = client.set_get_eventhandle().unwrap();
        let render = client.get_audiorenderclient().unwrap();
        let mut position = 0usize;
        let mut fill = |frames: usize| {
            let mut bytes = Vec::with_capacity(frames * BYTES_PER_FRAME);
            for _ in 0..frames {
                let sample = (0.01
                    * (position as f64 * frequency * std::f64::consts::TAU / 48_000.0).sin())
                    as f32;
                let sample = sample.to_le_bytes();
                bytes.extend_from_slice(&sample);
                bytes.extend_from_slice(&sample);
                position += 1;
            }
            render.write_to_device(&bytes, None).unwrap();
        };
        fill(client.get_available_space_in_frames().unwrap() as usize);
        client.start_stream().unwrap();
        println!("ERAUDIO_TONE_READY");
        std::io::stdout().flush().unwrap();
        let deadline = Instant::now() + Duration::from_secs(30);
        while Instant::now() < deadline {
            event.wait_for_event(1000).unwrap();
            fill(client.get_available_space_in_frames().unwrap() as usize);
        }
        client.stop_stream().unwrap();
    }

    fn capture_tones(child: &ToneProcess) -> (f64, f64) {
        let target = ProcessTarget::verified_descendant(child.0.id(), std::process::id()).unwrap();
        let capture = Capture::start(target).unwrap();
        let deadline = Instant::now() + Duration::from_millis(1200);
        let mut samples = Vec::new();
        while Instant::now() < deadline {
            thread::sleep(Duration::from_millis(40));
            let bytes = capture.read(4096).unwrap();
            samples.extend(
                bytes
                    .chunks_exact(BYTES_PER_FRAME)
                    .map(|frame| f32::from_le_bytes(frame[..4].try_into().unwrap()) as f64),
            );
        }
        capture.stop().unwrap();
        assert!(samples.len() >= 24_000, "Not enough audio was captured");
        let amplitude = |frequency: f64| {
            let (real, imaginary) = samples.iter().enumerate().fold(
                (0.0, 0.0),
                |(real, imaginary), (index, sample)| {
                    let phase = index as f64 * frequency * std::f64::consts::TAU / 48_000.0;
                    (
                        real + sample * phase.cos(),
                        imaginary + sample * phase.sin(),
                    )
                },
            );
            2.0 * real.hypot(imaginary) / samples.len() as f64
        };
        (amplitude(440.0), amplitude(1250.0))
    }

    #[test]
    #[ignore = "plays quiet test tones and requires a working Windows audio output"]
    fn captures_only_the_selected_process_when_another_process_is_playing() {
        let mut first = ToneProcess::start(440);
        let mut second = ToneProcess::start(1250);
        let (first_440, first_1250) = capture_tones(&first);
        let (second_440, second_1250) = capture_tones(&second);
        assert!(first.0.try_wait().unwrap().is_none(), "First tone stopped");
        assert!(
            second.0.try_wait().unwrap().is_none(),
            "Second tone stopped"
        );
        assert!(
            first_440 > 0.001 && first_1250 < first_440 * 0.05,
            "First capture: 440 Hz={first_440}, 1250 Hz={first_1250}"
        );
        assert!(
            second_1250 > 0.001 && second_440 < second_1250 * 0.05,
            "Second capture: 440 Hz={second_440}, 1250 Hz={second_1250}"
        );
    }

    #[test]
    #[ignore = "plays quiet test tones and requires a working Windows audio output"]
    fn stops_when_the_target_exits_and_captures_a_replacement_process() {
        let mut first = ToneProcess::start(440);
        let target = ProcessTarget::verified_descendant(first.0.id(), std::process::id()).unwrap();
        let capture = Capture::start(target).unwrap();
        first.0.kill().unwrap();
        first.0.wait().unwrap();

        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            match capture.read(480) {
                Err(error) => {
                    assert!(error.contains("no longer running"), "{error}");
                    break;
                }
                Ok(_) if Instant::now() < deadline => thread::sleep(Duration::from_millis(50)),
                Ok(_) => panic!("Capture continued after the target exited"),
            }
        }
        capture.stop().unwrap();

        let replacement = ToneProcess::start(1250);
        let (first_frequency, replacement_frequency) = capture_tones(&replacement);
        assert!(
            replacement_frequency > 0.001 && first_frequency < replacement_frequency * 0.05,
            "Replacement capture: 440 Hz={first_frequency}, 1250 Hz={replacement_frequency}"
        );
    }
}
