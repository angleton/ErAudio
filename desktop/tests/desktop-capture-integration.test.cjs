const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { chromium } = require('playwright');

function testWav() {
  const rate = 48000;
  const frames = rate * 15;
  const wav = Buffer.alloc(44 + frames * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) {
    wav.writeInt16LE(Math.round(4000 * Math.sin(2 * Math.PI * 440 * i / rate)), 44 + i * 2);
  }
  return wav;
}

async function availablePort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitForDesktop(endpoint, child) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Desktop exited with code ${child.exitCode}.`);
    try {
      const response = await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch (error) {
      if (error.name !== 'TypeError' && error.name !== 'TimeoutError') throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('The isolated desktop WebView did not start.');
}

test('desktop WebView visualizes its own audio without capturing another process', {
  skip: process.platform !== 'win32' || process.env.ERAUDIO_DESKTOP_CAPTURE_INTEGRATION !== '1',
  timeout: 90000,
}, async (t) => {
  const youtubeId = process.env.ERAUDIO_DESKTOP_CAPTURE_YOUTUBE_ID;
  assert.ok(!youtubeId || /^[\w-]{11}$/.test(youtubeId), 'The YouTube test video ID must be 11 characters.');
  const build = process.env.ERAUDIO_DESKTOP_CAPTURE_BUILD || 'debug';
  assert.ok(build === 'debug' || build === 'release', 'The desktop test build must be debug or release.');
  const running = execFileSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    "Get-Process | Where-Object { $_.ProcessName -eq 'eraudio-desktop' } | Select-Object -ExpandProperty Id",
  ], { encoding: 'utf8' }).trim();
  assert.equal(running, '', 'Close every running ErAudio desktop instance before this test.');

  const profile = await mkdtemp(path.join(os.tmpdir(), 'eraudio-capture-test-'));
  let child;
  let desktop;
  let other;
  t.after(async () => {
    try {
      try {
        if (other) await other.close();
      } finally {
        if (desktop) await desktop.close();
      }
    } finally {
      try {
        if (child?.pid && child.exitCode === null && child.signalCode === null) {
          const exited = once(child, 'exit');
          if (!child.kill()) throw new Error('Could not stop the desktop test process.');
          await exited;
        }
      } finally {
        await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
      }
    }
  });
  const endpoint = `http://127.0.0.1:${await availablePort()}`;
  const executable = path.join(__dirname, '..', 'src-tauri', 'target', build, 'eraudio-desktop.exe');
  child = spawn(executable, [], {
    env: {
      ...process.env,
      WEBVIEW2_USER_DATA_FOLDER: path.join(profile, 'webview'),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${new URL(endpoint).port} --remote-allow-origins=*`,
    },
    stdio: 'ignore',
  });
  await once(child, 'spawn');
  await waitForDesktop(endpoint, child);
  const browserCommandLine = execFileSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    `Get-CimInstance Win32_Process -Filter "ParentProcessId = ${child.pid}" | Where-Object { $_.Name -ieq 'msedgewebview2.exe' } | Select-Object -ExpandProperty CommandLine`,
  ], { encoding: 'utf8' });
  assert.ok(browserCommandLine.toLowerCase().includes(path.join(profile, 'webview').toLowerCase()),
    'WebView2 did not use the temporary test profile.');

  desktop = await chromium.connectOverCDP(endpoint);
  const context = desktop.contexts()[0];
  const page = context.pages()[0] || await context.waitForEvent('page', { timeout: 10000 });
  assert.ok(page, 'The desktop player page did not open.');
  await page.waitForURL('https://tauri.localhost/**');
  await page.waitForFunction(() => window.ErAudioDesktop?.audioCaptureSupported);
  assert.equal(await page.evaluate(() => window.ErAudioDesktop.audioCaptureSupported()), true);

  other = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const otherPage = await other.newPage();
  await otherPage.goto('about:blank');
  const otherRms = await otherPage.evaluate(async () => {
    const audio = new AudioContext();
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    const analyzer = audio.createAnalyser();
    oscillator.frequency.value = 1250;
    gain.gain.value = 0.03;
    oscillator.connect(gain).connect(analyzer).connect(audio.destination);
    oscillator.start();
    await audio.resume();
    await new Promise((resolve) => setTimeout(resolve, 200));
    const samples = new Float32Array(analyzer.fftSize);
    analyzer.getFloatTimeDomainData(samples);
    window.testAudio = { audio, oscillator };
    return Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
  });
  assert.ok(otherRms > 0.01, `The independent test tone was silent: ${otherRms}`);

  await page.evaluate(() => {
    window.captureProbe = { samples: [], analyzerPeak: -Infinity, renderedLevel: 0 };
    const read = window.ErAudioDesktop.readAudioCapture;
    window.ErAudioDesktop.readAudioCapture = async (size) => {
      const bytes = await read(size);
      const samples = new Float32Array(bytes);
      for (let i = 0; i < samples.length; i += 2) window.captureProbe.samples.push(samples[i]);
      return bytes;
    };
    const readFrequencies = AnalyserNode.prototype.getFloatFrequencyData;
    AnalyserNode.prototype.getFloatFrequencyData = function (bins) {
      readFrequencies.call(this, bins);
      if (this.fftSize === 32768) {
        const index = Math.round(440 * this.fftSize / this.context.sampleRate);
        window.captureProbe.analyzerPeak = Math.max(window.captureProbe.analyzerPeak, bins[index]);
      }
    };
    const draw = ErAudioSpectrum.prototype.draw;
    ErAudioSpectrum.prototype.draw = function (...args) {
      draw.apply(this, args);
      window.captureProbe.renderedLevel = Math.max(window.captureProbe.renderedLevel, ...this.bandLevels);
    };
  });
  await page.locator('#btn-pl').click();
  await page.locator('#show-local-audio').click();
  await page.locator('#local-audio-files').setInputFiles({
    name: 'capture-test.wav', mimeType: 'audio/wav', buffer: testWav(),
  });
  await page.locator('#local-audio-list [data-source="wav"]').click();
  await page.waitForFunction(() => !localAudio.paused && localAudio.currentTime > 0.1);
  await page.locator('#live-level-share').click();
  await page.waitForFunction(() => document.querySelector('#live-level-setup').hidden);
  await page.waitForTimeout(3000);
  const playing = await page.evaluate(() => {
    const samples = window.captureProbe.samples.splice(0);
    const amplitude = (frequency) => {
      let real = 0;
      let imaginary = 0;
      samples.forEach((value, i) => {
        const phase = i * frequency * 2 * Math.PI / 48000;
        real += value * Math.cos(phase);
        imaginary += value * Math.sin(phase);
      });
      return 2 * Math.hypot(real, imaginary) / samples.length;
    };
    return { count: samples.length, target: amplitude(440), other: amplitude(1250),
      analyzerPeak: window.captureProbe.analyzerPeak, renderedLevel: window.captureProbe.renderedLevel };
  });
  assert.ok(playing.count > 48000, `Not enough captured samples: ${playing.count}`);
  assert.ok(playing.target > 0.01, `The desktop tone was not captured: ${playing.target}`);
  assert.ok(playing.other < playing.target * 0.05, `Independent audio leaked into capture: ${playing.other}`);
  assert.ok(playing.analyzerPeak > -65, `The visualizer did not receive the tone: ${playing.analyzerPeak}`);
  assert.ok(playing.renderedLevel > 0.2, `The spectrum did not render the tone: ${playing.renderedLevel}`);

  await page.evaluate(() => localAudio.pause());
  await page.waitForTimeout(2500);
  const paused = await page.evaluate(() => {
    const samples = window.captureProbe.samples.splice(0).slice(-24000);
    return { count: samples.length, rms: Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length) };
  });
  assert.equal(paused.count, 24000);
  assert.ok(paused.rms < 0.001, `Capture contained audio while the player was paused: ${paused.rms}`);

  if (youtubeId) {
    await page.waitForFunction(() => ytReady, null, { timeout: 30000 });
    await page.evaluate((videoId) => {
      controls.volume.value = 10;
      controls.volume.dispatchEvent(new Event('input', { bubbles: true }));
      playTrack(null, { videoId, title: 'Capture test', duration: '--:--' });
    }, youtubeId);
    await page.waitForTimeout(1000);
    if (await page.evaluate(() => ytPlayer.getPlayerState() !== YT.PlayerState.PLAYING)) {
      await page.locator('#visualizer-play').click();
    }
    await page.waitForFunction(() => ytPlayer.getPlayerState() === YT.PlayerState.PLAYING, null, { timeout: 30000 });
    assert.equal(await page.evaluate(() => playerVisible()), true, 'The YouTube player must remain visible.');
    await page.evaluate(() => {
      window.captureProbe.samples.length = 0;
      window.captureProbe.renderedLevel = 0;
    });
    await page.waitForTimeout(5000);
    const youtube = await page.evaluate(() => {
      const samples = window.captureProbe.samples.splice(0);
      return { count: samples.length, rms: Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length),
        renderedLevel: window.captureProbe.renderedLevel };
    });
    assert.ok(youtube.count > 48000, `Not enough YouTube capture samples: ${youtube.count}`);
    assert.ok(youtube.rms > 0.0001, `No audible YouTube audio was captured: ${youtube.rms}`);
    assert.ok(youtube.renderedLevel > 0.05, `The spectrum did not render YouTube audio: ${youtube.renderedLevel}`);
    await page.evaluate(() => ytPlayer.pauseVideo());
    await page.waitForFunction(() => ytPlayer.getPlayerState() === YT.PlayerState.PAUSED);
    await page.waitForTimeout(2500);
    const youtubePaused = await page.evaluate(() => {
      const samples = window.captureProbe.samples.splice(0).slice(-24000);
      return { count: samples.length, rms: Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length) };
    });
    assert.equal(youtubePaused.count, 24000);
    assert.ok(youtubePaused.rms < 0.001, `Independent audio leaked into paused YouTube capture: ${youtubePaused.rms}`);
  }

  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await page.waitForFunction(() => !document.querySelector('#live-level-share').disabled);
  await page.locator('#live-level-share').click();
  await page.waitForFunction(() => document.querySelector('#live-level-setup').hidden);
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await page.waitForFunction(() => !document.querySelector('#live-level-share').disabled);
});
