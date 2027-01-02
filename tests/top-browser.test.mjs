import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { chromium, firefox } from 'playwright';
import worker from '../cloudflare/history-worker.mjs';
import { audience, jwk, token, testDatabase } from './history-fixture.mjs';

async function serve(t, handler) {
  const server = createServer((req, res) => {
    handler(req, res).catch((error) => {
      t.diagnostic(error.stack);
      res.writeHead(500).end();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/updates/web.js', ['updates/web.js', 'text/javascript']],
  ['/updates/playback.js', ['updates/playback.js', 'text/javascript']],
  ['/updates/desktop.js', ['updates/desktop.js', 'text/javascript']],
  ['/updates/updates.css', ['updates/updates.css', 'text/css']],
  ['/history.js', ['history.js', 'text/javascript']],
  ['/history-sync.js', ['history-sync.js', 'text/javascript']],
  ['/local-audio.js', ['local-audio.js', 'text/javascript']],
  ['/bpm/tempo.js', ['bpm/tempo.js', 'text/javascript']],
  ['/visualizer/spectrum.js', ['visualizer/spectrum.js', 'text/javascript']],
  ['/visualizer/drawn-spectrum.js', ['visualizer/drawn-spectrum.js', 'text/javascript']],
  ['/desktop-audio-worklet.js', ['desktop/desktop-audio-worklet.js', 'text/javascript']],
  ['/skin/vendor/fflate.js', ['skin/vendor/fflate.js', 'text/javascript']],
  ['/skin/skin.js', ['skin/skin.js', 'text/javascript']],
  ['/assets/desktop/eraudio.ico', ['assets/desktop/eraudio.ico', 'image/x-icon']],
  ['/styles.css', ['styles.css', 'text/css']],
]);

test('desktop update pauses, checkpoints, and restores a listening session', async (t) => {
  const origin = await serve(t, async (req, res) => {
    if (req.url === '/desktop') {
      const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
      return res.writeHead(200, { 'Content-Type': 'text/html' }).end(html.replace(
        '<script src="app.js" defer></script>',
        '<link rel="stylesheet" href="desktop.css"><script src="updates/desktop.js" defer></script><script src="desktop.js" defer></script><script src="app.js" defer></script>',
      ));
    }
    const asset = {
      '/desktop.css': ['desktop/desktop.css', 'text/css'],
      '/desktop.js': ['desktop/desktop.js', 'text/javascript'],
    }[req.url] || assets.get(req.url);
    if (!asset) return res.writeHead(404).end();
    const [file, type] = asset;
    res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  async function openUpdatePage({ failInstall = false, cancelInstaller = false } = {}) {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.addInitScript(({ failInstall, cancelInstaller }) => {
      window.confirm = () => !window.cancelUpdate;
      window.updateInstalls = 0;
      window.taskbarUpdateRequested = false;
      window.__TAURI__ = { core: { invoke: async (command, args) => {
        if (command === 'desktop_titlebar_ready') return true;
        if (command === 'desktop_take_taskbar_update_request') {
          const requested = window.taskbarUpdateRequested;
          window.taskbarUpdateRequested = false;
          return { requested, registration_error: null };
        }
        if (command === 'desktop_check_updates') return '2.21.1';
        if (command === 'desktop_app_version') return localStorage.getItem('test:installed') || '2.20.1';
        if (command === 'desktop_install_update') {
          window.updateInstalls++;
          if (failInstall) throw new Error('test installer failed');
          if (!cancelInstaller) localStorage.setItem('test:installed', args.version);
          else localStorage.setItem('test:installer-started', 'true');
          return new Promise(() => {});
        }
      } } };
    }, { failInstall, cancelInstaller });
    await page.goto(`${origin}/desktop`);
    await page.locator('#desktop-update-status[aria-disabled="false"]').waitFor();
    return page;
  }
  const page = await openUpdatePage();
  await page.evaluate(async () => {
    await localHistoryReady;
    window.YT = { PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 } };
    window.updatePlayer = { state: 1, position: 8, pauses: 0 };
    playingTrack = { videoId: 'abcdefghijk', title: 'Update test', duration: '1:00' };
    ytReady = true;
    ytPlayer = {
      getPlayerState: () => window.updatePlayer.state,
      getVideoData: () => ({ video_id: 'abcdefghijk' }),
      getCurrentTime: () => window.updatePlayer.position,
      getDuration: () => 60,
      getPlaybackRate: () => 1,
      setPlaybackRate() {},
      pauseVideo() {
        window.updatePlayer.pauses++;
        setTimeout(() => { window.updatePlayer.state = 2; }, 100);
      },
    };
    const start = Date.now() - 8000;
    listeningHistory.update({ videoId: 'abcdefghijk', position: 0, playing: true, now: start });
    listeningHistory.update({ videoId: 'abcdefghijk', position: 8, playing: true, now: start + 8000 });
  });
  await page.evaluate(() => {
    window.taskbarUpdateRequested = true;
    window.dispatchEvent(new Event('eraudio-taskbar-update-check'));
  });
  await page.waitForFunction(() => localStorage.getItem('test:installed') === '2.21.1');
  const before = await page.evaluate(async () => {
    const marker = JSON.parse(localStorage.getItem('eraudio:desktop-update'));
    const checkpoint = await listeningHistory.loadUpdateCheckpoint(marker.target);
    return { marker, checkpoint, paused: window.updatePlayer.state, pauses: window.updatePlayer.pauses };
  });
  assert.equal(before.paused, 2);
  assert.ok(before.pauses > 0);
  assert.equal(before.checkpoint.playback.position, 8);
  assert.equal(before.checkpoint.checkpoint.session.counted, true);
  await page.reload();
  await page.waitForFunction(() => desktopUpdateStartup === null && desktopRecoveredCheckpoint);
  await page.reload();
  await page.waitForFunction(() => desktopUpdateStartup === null && desktopRecoveredCheckpoint);
  const after = await page.evaluate(async () => {
    const restored = { track: playingTrack.videoId, cue: desktopUpdateCue, current: listeningHistory.current,
      session: listeningHistory.session, history: await listeningHistory.getAll() };
    const now = Date.now();
    discardRecoveredDesktopUpdate();
    listeningHistory.update({ videoId: 'abcdefghijk', position: 8, playing: true, now });
    listeningHistory.update({ videoId: 'abcdefghijk', position: 13, playing: true, now: now + 5000 });
    listeningHistory.close(now + 5000);
    restored.resumed = await listeningHistory.getAll();
    return restored;
  });
  assert.equal(after.track, 'abcdefghijk');
  assert.equal(after.cue.position, 8);
  assert.equal(after.current, null);
  assert.equal(after.session.id, before.checkpoint.checkpoint.session.id);
  assert.equal(after.resumed.videos[0].plays, 1);
  assert.deepEqual(after.resumed.spans.map(({ start, end }) => [start, end]), [[0, 13]]);

  await t.test('cancellation and installer errors leave playback data intact', async () => {
    const failure = await openUpdatePage({ failInstall: true });
    await failure.evaluate(() => { window.cancelUpdate = true; });
    await failure.locator('#desktop-update-status').click();
    assert.equal(await failure.evaluate(() => window.updateInstalls), 0);
    const sessionId = await failure.evaluate(async () => {
      window.cancelUpdate = false;
      await localHistoryReady;
      window.YT = { PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 } };
      playingTrack = { videoId: 'abcdefghijk', title: 'Update test', duration: '1:00' };
      ytReady = true;
      ytPlayer = { getPlayerState: () => 2, getVideoData: () => ({ video_id: 'abcdefghijk' }),
        getCurrentTime: () => 3, getDuration: () => 60, getPlaybackRate: () => 1 };
      const now = Date.now() - 3000;
      listeningHistory.update({ videoId: 'abcdefghijk', position: 0, playing: true, now });
      listeningHistory.update({ videoId: 'abcdefghijk', position: 3, playing: true, now: now + 3000 });
      listeningHistory.close(now + 3000);
      return listeningHistory.session.id;
    });
    await failure.locator('#desktop-update-status').click();
    await failure.waitForFunction(() => document.querySelector('#desktop-update-status').textContent === 'UPD !');
    const result = await failure.evaluate(async () => ({
      marker: localStorage.getItem('eraudio:desktop-update'),
      checkpoint: await listeningHistory.loadUpdateCheckpoint('2.21.1'),
      installs: window.updateInstalls,
      dialog: Boolean(document.querySelector('dialog:modal')),
      session: listeningHistory.session,
      end: listeningHistory.last.end,
    }));
    assert.equal(result.installs, 1);
    assert.equal(result.marker, null);
    assert.equal(result.checkpoint, null);
    assert.equal(result.dialog, false);
    assert.equal(result.session.id, sessionId);
    assert.equal(result.end, 3);
    assert.match(await failure.locator('#desktop-update-status').getAttribute('aria-label'), /test installer failed/i);
    await failure.close();
  });

  await t.test('unconfirmed YouTube pause cannot start the installer', async () => {
    const stuck = await openUpdatePage();
    await stuck.evaluate(async () => {
      await localHistoryReady;
      window.YT = { PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 } };
      playingTrack = { videoId: 'abcdefghijk', title: 'Update test', duration: '1:00' };
      ytReady = true;
      ytPlayer = { getPlayerState: () => 1, getVideoData: () => ({ video_id: 'abcdefghijk' }),
        getCurrentTime: () => 2, getDuration: () => 60, getPlaybackRate: () => 1, pauseVideo() {} };
    });
    await stuck.locator('#desktop-update-status').click();
    await stuck.waitForFunction(() => document.querySelector('#desktop-update-status').textContent === 'UPD !');
    assert.equal(await stuck.evaluate(() => window.updateInstalls), 0);
    assert.equal(await stuck.evaluate(() => localStorage.getItem('eraudio:desktop-update')), null);
    assert.match(await stuck.locator('#desktop-update-status').getAttribute('aria-label'), /did not confirm/i);
    await stuck.close();
  });

  await t.test('history changes during the update prevent installation', async () => {
    const changed = await openUpdatePage();
    await changed.evaluate(async () => {
      await localHistoryReady;
      const save = listeningHistory.saveUpdateCheckpoint.bind(listeningHistory);
      listeningHistory.saveUpdateCheckpoint = async (...args) => {
        const id = await save(...args);
        window.checkpointSaved = true;
        await new Promise((resolve) => { window.releaseCheckpoint = resolve; });
        return id;
      };
    });
    await changed.locator('#desktop-update-status').click();
    await changed.waitForFunction(() => window.checkpointSaved);
    await changed.evaluate(() => {
      listeningHistory.endSession();
      window.releaseCheckpoint();
    });
    await changed.waitForFunction(() => document.querySelector('#desktop-update-status').textContent === 'UPD !');
    const state = await changed.evaluate(async () => ({
      installs: window.updateInstalls,
      marker: localStorage.getItem('eraudio:desktop-update'),
      checkpoint: await listeningHistory.loadUpdateCheckpoint('2.21.1'),
    }));
    assert.deepEqual(state, { installs: 0, marker: null, checkpoint: null });
    assert.match(await changed.locator('#desktop-update-status').getAttribute('aria-label'), /changed while saving/i);
    await changed.close();
  });

  await t.test('failed recovery cleanup blocks playback until restart', async () => {
    const cleanup = await openUpdatePage({ failInstall: true });
    await cleanup.evaluate(async () => {
      await localHistoryReady;
      const remove = Storage.prototype.removeItem;
      Storage.prototype.removeItem = function removeItem(key) {
        if (key === 'eraudio:desktop-update') throw new Error('test local storage failure');
        return remove.call(this, key);
      };
      listeningHistory.discardUpdateCheckpoint = async () => { throw new Error('test history failure'); };
    });
    await cleanup.locator('#desktop-update-status').click();
    await cleanup.waitForFunction(() => document.querySelector('dialog:modal')?.textContent.includes('Close and reopen'));
    assert.notEqual(await cleanup.evaluate(() => localStorage.getItem('eraudio:desktop-update')), null);
    await cleanup.reload();
    await cleanup.waitForFunction(() => desktopUpdateStartup === null && desktopRecoveredCheckpoint);
    assert.match(await cleanup.locator('#playback-warning').innerText(), /not installed/i);
    await cleanup.close();
  });

  await t.test('canceling the Windows installer restores the old version paused', async () => {
    const canceled = await openUpdatePage({ cancelInstaller: true });
    await canceled.evaluate(async () => {
      await localHistoryReady;
      window.YT = { PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 } };
      playingTrack = { videoId: 'abcdefghijk', title: 'Update test', duration: '1:00' };
      ytReady = true;
      ytPlayer = { getPlayerState: () => 2, getVideoData: () => ({ video_id: 'abcdefghijk' }),
        getCurrentTime: () => 3, getDuration: () => 60, getPlaybackRate: () => 1 };
      const now = Date.now() - 3000;
      listeningHistory.update({ videoId: 'abcdefghijk', position: 0, playing: true, now });
      listeningHistory.update({ videoId: 'abcdefghijk', position: 3, playing: true, now: now + 3000 });
      listeningHistory.close(now + 3000);
    });
    await canceled.locator('#desktop-update-status').click();
    await canceled.waitForFunction(() => localStorage.getItem('test:installer-started') === 'true');
    await canceled.reload();
    await canceled.waitForFunction(() => desktopUpdateStartup === null && desktopRecoveredCheckpoint);
    assert.equal(await canceled.evaluate(() => desktopUpdateCue.position), 3);
    assert.match(await canceled.locator('#playback-warning').innerText(), /not installed.*restored paused/i);
    await canceled.close();
  });

  await t.test('account recovery waits for the matching account', async () => {
    const accountPage = await openUpdatePage();
    await accountPage.evaluate(async () => {
      const store = new ErAudioHistory.ListeningHistory('eraudio-history-test-account-1');
      await store.init();
      const now = Date.now();
      store.update({ videoId: 'abcdefghijk', position: 0, playing: true, now });
      store.update({ videoId: 'abcdefghijk', position: 3, playing: true, now: now + 3000 });
      store.close(now + 3000);
      const id = await store.saveUpdateCheckpoint('2.21.1', {
        videoId: 'abcdefghijk', title: 'Private test', duration: '1:00', local: false,
        state: 'paused', position: 3, speed: 1,
      });
      localStorage.setItem('eraudio:desktop-update', JSON.stringify({
        target: '2.21.1', origin: '2.20.1', dbName: store.dbName, id,
      }));
      localStorage.setItem('test:installed', '2.21.1');
      store.closeDatabase();
    });
    await accountPage.reload();
    await accountPage.waitForFunction(() => document.querySelector('#playback-warning').textContent.includes('same history account'));
    await accountPage.evaluate(async () => {
      const wrong = new ErAudioHistory.ListeningHistory('eraudio-history-other-account-1');
      await wrong.init();
      changeHistoryStore(wrong);
    });
    await accountPage.waitForFunction(() => !desktopUpdateRestoring);
    assert.notEqual(await accountPage.evaluate(() => localStorage.getItem('eraudio:desktop-update')), null);
    assert.equal(await accountPage.evaluate(() => listeningHistory.session), null);
    await accountPage.evaluate(() => announceEvent({ type: 'error', name: 'Another warning remains.' }));
    await accountPage.getByText('Sign in to the same history account used before the update to restore your paused playback.').first().waitFor();
    await accountPage.evaluate(async () => {
      const correct = new ErAudioHistory.ListeningHistory('eraudio-history-test-account-1');
      await correct.init();
      changeHistoryStore(correct);
    });
    await accountPage.waitForFunction(() => desktopUpdateStartup === null && desktopRecoveredCheckpoint);
    assert.doesNotMatch(await accountPage.locator('#event-status').innerText(), /same history account/i);
    assert.match(await accountPage.locator('#event-status').innerText(), /Another warning remains/);
    assert.equal(await accountPage.locator('#event-notice').isVisible(), true);
    const recovered = await accountPage.evaluate(() => ({
      id: listeningHistory.session.id, counted: listeningHistory.session.counted,
      track: playingTrack.videoId, position: desktopUpdateCue.position,
    }));
    assert.equal(recovered.counted, false);
    assert.equal(recovered.track, 'abcdefghijk');
    assert.equal(recovered.position, 3);
    await accountPage.evaluate(() => {
      const now = Date.now();
      listeningHistory.update({ videoId: 'abcdefghijk', position: 3, playing: true, now });
      listeningHistory.update({ videoId: 'abcdefghijk', position: 4, playing: true, now: now + 1000 });
      settleRecoveredListening();
    });
    assert.notEqual(await accountPage.evaluate(() => localStorage.getItem('eraudio:desktop-update')), null);
    await accountPage.evaluate(() => {
      const span = listeningHistory.current;
      listeningHistory.update({ videoId: 'abcdefghijk', position: 6, playing: true, now: span.lastTick + 2000 });
      settleRecoveredListening();
    });
    await accountPage.waitForFunction(() => localStorage.getItem('eraudio:desktop-update') === null);
    const savedHistory = await accountPage.evaluate(() => listeningHistory.getAll());
    assert.equal(savedHistory.videos[0].plays, 1);
    assert.deepEqual(savedHistory.spans.map(({ start, end }) => [start, end]), [[0, 6]]);
    await accountPage.close();
  });

  await t.test('successful recovery clears its only warning even without saved playback', async () => {
    const accountPage = await openUpdatePage();
    await accountPage.evaluate(async () => {
      const store = new ErAudioHistory.ListeningHistory('eraudio-history-test-account-2');
      await store.init();
      const id = await store.saveUpdateCheckpoint('2.21.1', null);
      localStorage.setItem('eraudio:desktop-update', JSON.stringify({
        target: '2.21.1', origin: '2.20.1', dbName: store.dbName, id,
      }));
      localStorage.setItem('test:installed', '2.21.1');
      store.closeDatabase();
    });
    await accountPage.reload();
    await accountPage.waitForFunction(() => document.querySelector('#playback-warning').textContent.includes('same history account'));
    await accountPage.evaluate(async () => {
      const store = new ErAudioHistory.ListeningHistory('eraudio-history-test-account-2');
      await store.init();
      changeHistoryStore(store);
    });
    await accountPage.waitForFunction(() => desktopUpdateStartup === null && desktopRecoveredCheckpoint);
    assert.equal(await accountPage.locator('#event-notice').isHidden(), true);
    assert.equal(await accountPage.locator('#playback-warning').isHidden(), true);
    await accountPage.close();
  });

  await t.test('playback before account reconnection is not replaced by stale recovery', async () => {
    const changed = await openUpdatePage();
    await changed.evaluate(async () => {
      const store = new ErAudioHistory.ListeningHistory('eraudio-history-pending-account-1');
      await store.init();
      const id = await store.saveUpdateCheckpoint('2.21.1', {
        videoId: 'abcdefghijk', title: 'Private test', duration: '1:00', local: false,
        state: 'paused', position: 3, speed: 1,
      });
      localStorage.setItem('eraudio:desktop-update', JSON.stringify({
        target: '2.21.1', origin: '2.20.1', dbName: store.dbName, id,
      }));
      localStorage.setItem('test:installed', '2.21.1');
      store.closeDatabase();
    });
    await changed.reload();
    await changed.waitForFunction(() => document.querySelector('#playback-warning').textContent.includes('same history account'));
    await changed.evaluate(async () => {
      localHistory.update({ videoId: 'lmnopqrstuv', position: 0, playing: true });
      localHistory.close();
      const store = new ErAudioHistory.ListeningHistory('eraudio-history-pending-account-1');
      await store.init();
      changeHistoryStore(store);
    });
    await changed.waitForFunction(() => document.querySelector('#playback-warning').textContent.includes('Playback changed'));
    assert.match(await changed.locator('#event-status').innerText(), /same history account/i);
    assert.notEqual(await changed.evaluate(() => localStorage.getItem('eraudio:desktop-update')), null);
    assert.equal(await changed.evaluate(() => listeningHistory.session), null);
    await changed.close();
  });

  await t.test('a local file is reselected before continuing the same session', async () => {
    const localPage = await openUpdatePage();
    const externalRequests = [];
    localPage.on('request', (request) => {
      if (new URL(request.url()).origin !== origin) externalRequests.push(request.url());
    });
    const audio = await readFile(new URL('./fixtures/tone.mp3', import.meta.url));
    const expectedSession = await localPage.evaluate(async (bytes) => {
      await localHistoryReady;
      const file = new File([new Uint8Array(bytes)], 'tone.mp3', { type: 'audio/mpeg' });
      const { videoId, source } = await ErAudioLocalAudio.identify(file);
      const now = Date.now();
      listeningHistory.update({ videoId, position: 0, playing: true, now,
        getMeta: () => ({ videoId, title: 'tone.mp3', source }) });
      listeningHistory.update({ videoId, position: 0.3, playing: true, now: now + 300 });
      listeningHistory.close(now + 300);
      const session = listeningHistory.session.id;
      const id = await listeningHistory.saveUpdateCheckpoint('2.21.1', {
        videoId, title: 'tone.mp3', duration: '0:01', local: false,
        state: 'paused', position: 0.3, speed: 1, source,
      });
      localStorage.setItem('eraudio:desktop-update', JSON.stringify({
        target: '2.21.1', origin: '2.20.1', dbName: listeningHistory.dbName, id,
      }));
      localStorage.setItem('test:installed', '2.21.1');
      localStorage.setItem('eraudio:youtube-credentials', JSON.stringify({ googleClientId: '', youtubeApiKey: 'test-key' }));
      return session;
    }, Array.from(audio));
    await localPage.reload();
    await localPage.waitForFunction(() => desktopUpdateStartup === null && desktopRecoveredCheckpoint);
    assert.equal(externalRequests.some((url) => url.includes('file_')), false);
    assert.equal(await localPage.evaluate(() => localAudio.paused), true);
    await localPage.waitForTimeout(300);
    assert.equal(await localPage.evaluate(() => displayedPosition), 0.3);
    assert.equal(await localPage.evaluate(() => listeningHistory.session.id), expectedSession);
    const chooserPromise = localPage.waitForEvent('filechooser');
    await localPage.locator('.transport-btn[data-action="play"]').click();
    const chooser = await chooserPromise;
    const wrong = Buffer.from(audio);
    wrong[wrong.length - 1] ^= 1;
    await chooser.setFiles({ name: 'different.mp3', mimeType: 'audio/mpeg', buffer: wrong });
    await localPage.waitForFunction(() => document.querySelector('#local-audio-status').textContent.includes('does not match'));
    assert.equal(await localPage.evaluate(() => listeningHistory.session.id), expectedSession);
    assert.notEqual(await localPage.evaluate(() => localStorage.getItem('eraudio:desktop-update')), null);
    const retryPromise = localPage.waitForEvent('filechooser');
    await localPage.locator('.transport-btn[data-action="play"]').click();
    const retry = await retryPromise;
    await retry.setFiles({ name: 'tone.mp3', mimeType: 'audio/mpeg', buffer: audio });
    await localPage.waitForFunction(() => !localAudio.paused && localAudio.currentTime >= 0.3);
    assert.equal(await localPage.evaluate(() => listeningHistory.session.id), expectedSession);
    await localPage.evaluate(() => localAudio.pause());
    await localPage.close();
  });
});

for (const [name, engine] of [['chromium', chromium], ['firefox', firefox]]) {
  test(`API setup preserves playback and resumes only an accidental pause (${name})`, async (t) => {
    const origin = await serve(t, async (req, res) => {
      if (req.url === '/desktop') {
        const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
        return res.writeHead(200, { 'Content-Type': 'text/html' }).end(html.replace(
          '<script src="app.js" defer></script>',
          '<link rel="stylesheet" href="desktop.css"><script src="updates/desktop.js" defer></script><script src="desktop.js" defer></script><script src="app.js" defer></script>',
        ));
      }
      const asset = {
        '/desktop.css': ['desktop/desktop.css', 'text/css'],
        '/desktop.js': ['desktop/desktop.js', 'text/javascript'],
      }[req.url] || assets.get(req.url);
      if (!asset) return res.writeHead(404).end();
      const [file, type] = asset;
      res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
    });
    const browser = await engine.launch();
    t.after(() => browser.close());
    for (const desktop of [false, true]) {
      const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
      await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      if (desktop) await page.addInitScript(() => {
        window.__TAURI__ = { core: { invoke: async (command) => {
          if (command === 'desktop_titlebar_ready') return true;
          if (command === 'desktop_take_taskbar_update_request') return { requested: false, registration_error: null };
        } } };
      });
      await page.goto(`${origin}${desktop ? '/desktop' : '/'}`);
      if (desktop) await page.locator('#desktop-titlebar').waitFor();
      await page.evaluate(() => {
        window.YT = { PlayerState: { PLAYING: 1, PAUSED: 2, BUFFERING: 3 } };
        window.setupPlayer = { state: 1, plays: 0, pauses: 0 };
        ytReady = true;
        playingTrack = { videoId: 'abcdefghijk' };
        ytPlayer = {
          getPlayerState: () => window.setupPlayer.state,
          playVideo() { window.setupPlayer.state = 1; window.setupPlayer.plays++; },
          pauseVideo() { window.setupPlayer.state = 2; window.setupPlayer.pauses++; },
        };
        setVideoMode('small');
        positionFloatingVideo(0, 100);
      });
      const setup = page.locator('#credentials-dialog');
      const video = page.locator('#video-window');
      const open = page.locator('#youtube-settings');
      const cancel = page.locator('#credentials-cancel');
      await open.click();
      assert.equal(await setup.evaluate((dialog) => dialog.open && !dialog.matches(':modal')), true);
      assert.equal(await page.evaluate(() => window.setupPlayer.state), 1);
      const [panelBox, videoBox] = await Promise.all([setup.boundingBox(), video.boundingBox()]);
      assert.ok(panelBox.x + panelBox.width <= videoBox.x || panelBox.x >= videoBox.x + videoBox.width
        || panelBox.y + panelBox.height <= videoBox.y || panelBox.y >= videoBox.y + videoBox.height);
      await page.evaluate(() => positionFloatingVideo(850, 100));
      await page.waitForFunction(() => {
        const panel = document.querySelector('#credentials-dialog').getBoundingClientRect();
        const video = document.querySelector('#video-window').getBoundingClientRect();
        return panel.right <= video.left || panel.left >= video.right
          || panel.bottom <= video.top || panel.top >= video.bottom;
      });
      assert.equal(await page.evaluate(() => window.setupPlayer.state), 1);
      await page.locator('#btn-video').focus();
      await page.keyboard.down('Shift');
      assert.equal(await page.evaluate(() => pendingShiftTaps.size), 1);
      await page.keyboard.up('Shift');
      await page.locator('#api-key-input').fill('test-key');
      await cancel.click();
      assert.equal(await page.evaluate(() => window.setupPlayer.pauses), 0);

      if (!desktop && name === 'chromium') {
        await page.evaluate(() => {
          visualizerFullscreenButton.hidden = false;
          visualizerFullscreenButton.disabled = false;
          return document.querySelector('.winamp-container').requestFullscreen();
        });
        await page.waitForFunction(() => document.fullscreenElement === document.querySelector('.winamp-container'));
        await page.evaluate(() => showCredentialsDialog());
        assert.equal(await setup.isVisible(), true);
        assert.equal(await setup.evaluate((dialog) => document.fullscreenElement.contains(dialog)), true);
        await page.locator('#api-key-input').pressSequentially('x');
        assert.equal(await page.evaluate(() => document.fullscreenElement === document.querySelector('.winamp-container')), true);
        await cancel.click();
        await page.evaluate(() => document.exitFullscreen());
      }

      await page.setViewportSize({ width: 480, height: 310 });
      await page.evaluate(() => positionFloatingVideo(0, 60));
      await open.click();
      assert.equal(await setup.evaluate((dialog) => dialog.open && !dialog.matches(':modal')), true);
      assert.equal(await page.evaluate(() => window.setupPlayer.state), 2);
      assert.equal(await video.evaluate((element) => element.hidden && element.inert), true);
      const compactPanel = await setup.boundingBox();
      const compactCancel = await cancel.boundingBox();
      assert.ok(compactCancel.y >= compactPanel.y && compactCancel.y + compactCancel.height <= compactPanel.y + compactPanel.height,
        'The cancel button must be visible without scrolling the compact panel');
      await cancel.click();
      await page.waitForFunction(() => window.setupPlayer.state === 1);
      assert.equal(await page.evaluate(() => window.setupPlayer.plays), 1);
      assert.equal(await video.evaluate((element) => !element.hidden && !element.inert), true);

      await open.click();
      await page.locator('#api-key-input').fill('another-key');
      await cancel.click();
      await page.waitForFunction(() => !document.querySelector('#video-window').hidden);
      assert.equal(await page.evaluate(() => window.setupPlayer.state), 2);
      assert.equal(await page.evaluate(() => window.setupPlayer.plays), 1);

      await open.click();
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#video-window').hidden);
      assert.equal(await page.evaluate(() => window.setupPlayer.plays), 1);

      await page.evaluate(() => { window.setupPlayer.state = 1; });
      await open.click();
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => window.setupPlayer.state === 1);
      assert.equal(await page.evaluate(() => window.setupPlayer.plays), 2);

      await open.click();
      await page.keyboard.press('Tab');
      await cancel.click();
      await page.waitForFunction(() => !document.querySelector('#video-window').hidden);
      assert.equal(await page.evaluate(() => window.setupPlayer.state), 2);
      assert.equal(await page.evaluate(() => window.setupPlayer.plays), 2);

      await page.evaluate(() => { window.setupPlayer.state = 1; });
      await open.click();
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { value: true, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
        delete document.hidden;
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await cancel.click();
      await page.waitForFunction(() => !document.querySelector('#video-window').hidden);
      assert.equal(await page.evaluate(() => window.setupPlayer.state), 2);
      assert.equal(await page.evaluate(() => window.setupPlayer.plays), 2);

      await page.evaluate(() => { window.setupPlayer.state = 1; });
      await open.click();
      await page.locator('#credentials-form button[type="submit"]').click();
      await page.waitForFunction(() => !document.querySelector('#video-window').hidden);
      assert.equal(await page.evaluate(() => window.setupPlayer.state), 2);
      assert.equal(await page.evaluate(() => window.setupPlayer.plays), 2);

      await page.evaluate(() => {
        window.setupPlayer.state = 1;
        ytPlayer.pauseVideo = () => { window.setupPlayer.pauses++; };
      });
      await open.click();
      await cancel.click();
      await page.waitForFunction(() => credentialsPendingResume !== null);
      await page.evaluate(() => {
        window.setupPlayer.state = 2;
        onPlayerStateChange({ data: YT.PlayerState.PAUSED });
      });
      assert.equal(await page.evaluate(() => window.setupPlayer.state), 1);
      assert.equal(await page.evaluate(() => window.setupPlayer.plays), 3);

      await open.click();
      await cancel.click();
      await page.waitForFunction(() => credentialsPendingResume !== null);
      await page.keyboard.press('Tab');
      await page.evaluate(() => {
        window.setupPlayer.state = 2;
        onPlayerStateChange({ data: YT.PlayerState.PAUSED });
      });
      assert.equal(await page.evaluate(() => window.setupPlayer.state), 2);
      assert.equal(await page.evaluate(() => window.setupPlayer.plays), 3);

      await page.evaluate(() => {
        window.setupPlayer.state = 3;
        ytPlayer.pauseVideo = () => { window.setupPlayer.state = 2; window.setupPlayer.pauses++; };
      });
      await open.click();
      await cancel.click();
      await page.waitForFunction(() => window.setupPlayer.state === 1);
      assert.equal(await page.evaluate(() => window.setupPlayer.plays), 4);

      await open.click();
      await page.evaluate(() => { playingTrack = { videoId: 'lmnopqrstuv' }; });
      await cancel.click();
      await page.waitForFunction(() => !document.querySelector('#video-window').hidden);
      assert.equal(await page.evaluate(() => window.setupPlayer.state), 2);
      assert.equal(await page.evaluate(() => window.setupPlayer.plays), 4);
      await page.close();
    }
  });
}

test('desktop TOP keeps its collapse control beside the native window controls', async (t) => {
  const origin = await serve(t, async (req, res) => {
    if (req.url === '/ErAudio.json') return res.writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ historySync: { endpoint: origin, googleClientId: 'test.apps.googleusercontent.com' } }));
    if (req.url === '/desktop') {
      const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
      return res.writeHead(200, { 'Content-Type': 'text/html' }).end(html.replace(
        '<script src="app.js" defer></script>',
        '<link rel="stylesheet" href="desktop.css"><script src="updates/desktop.js" defer></script><script src="desktop.js" defer></script><script src="app.js" defer></script>',
      ));
    }
    const asset = {
      '/desktop.css': ['desktop/desktop.css', 'text/css'],
      '/desktop.js': ['desktop/desktop.js', 'text/javascript'],
    }[req.url] || assets.get(req.url);
    if (!asset) return res.writeHead(404).end();
    const [file, type] = asset;
    res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
  await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    window.__TAURI__ = { core: { invoke: async (command) => {
      if (command === 'desktop_titlebar_ready') return true;
      if (command === 'desktop_take_taskbar_update_request') return { requested: false, registration_error: null };
      if (command === 'desktop_check_updates') return '2.1.1';
    } } };
  });
  await page.goto(`${origin}/desktop`);
  const titlebar = page.locator('#desktop-titlebar');
  await titlebar.waitFor();
  await page.locator('#account-google-button button').waitFor();
  const history = page.locator('#history-window');
  const collapse = history.getByRole('button', { name: 'Collapse listening history panel' });

  await page.evaluate(() => {
    document.querySelector('#account-controls').hidden = false;
    document.querySelector('#account-google-button').hidden = true;
    const account = document.querySelector('#account-label');
    account.hidden = false;
    account.textContent = 'a-long-account-name@example.com';
    document.querySelector('#account-sign-out').hidden = false;
    document.querySelector('#youtube-login-label').textContent = 'A long YouTube channel name';
  });
  for (const { width, height } of [{ width: 1000, height: 900 }, { width: 480, height: 310 }]) {
    await page.setViewportSize({ width, height });
    await page.locator('#btn-hist').click();
    await history.waitFor({ state: 'visible' });
    const layout = await page.evaluate(() => {
      const title = document.querySelector('#desktop-titlebar').getBoundingClientRect();
      const button = document.querySelector('#history-window .pane-minimize');
      const rect = button.getBoundingClientRect();
      const help = document.querySelector('#desktop-titlebar .title-bar-help').getBoundingClientRect();
      const update = document.querySelector('#desktop-update-status');
      const updateBox = update.getBoundingClientRect();
      const updateRange = document.createRange();
      updateRange.selectNodeContents(update);
      const updateText = updateRange.getBoundingClientRect();
      const controls = ['.title-bar-help', '.title-bar-brand', '#account-label', '#account-sign-out', '#desktop-update-status',
        '#youtube-login', '#youtube-settings'].map((selector) => {
        const element = document.querySelector(`#desktop-titlebar ${selector}`);
        const box = element.getBoundingClientRect();
        return { selector, left: box.left, right: box.right, width: box.width };
      });
      return {
        titleTop: title.top, titleBottom: title.bottom, nativeLeft: title.right - 156,
        buttonTop: rect.top, buttonBottom: rect.bottom, buttonLeft: rect.left, buttonRight: rect.right,
        historyTop: document.querySelector('#history-window').getBoundingClientRect().top,
        helpRight: help.right, hit: document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) === button,
        rootScroll: document.scrollingElement.scrollTop,
        dragRegion: getComputedStyle(button).webkitAppRegion,
        updateFits: updateText.left >= updateBox.left && updateText.right <= updateBox.right
          && updateText.top >= title.top && updateText.bottom <= title.bottom,
        controls,
      };
    });
    assert.equal(layout.titleTop, 0, JSON.stringify(layout));
    assert.equal(layout.rootScroll, 0, JSON.stringify(layout));
    assert.ok(layout.historyTop >= layout.titleBottom, JSON.stringify(layout));
    assert.ok(layout.buttonTop >= layout.titleTop && layout.buttonBottom <= layout.titleBottom, JSON.stringify(layout));
    assert.ok(layout.buttonLeft >= layout.helpRight && layout.buttonRight <= layout.nativeLeft, JSON.stringify(layout));
    assert.equal(layout.hit, true, JSON.stringify(layout));
    assert.equal(layout.updateFits, true, JSON.stringify(layout));
    assert.equal(layout.dragRegion, 'no-drag');
    for (const [index, control] of layout.controls.entries()) {
      assert.ok(control.width > 0 && control.right <= layout.buttonLeft, JSON.stringify(layout));
      if (index) assert.ok(control.left >= layout.controls[index - 1].right, JSON.stringify(layout));
    }
    await page.locator('#video-window').evaluate((element) => {
      element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    });
    assert.equal((await titlebar.boundingBox()).y, 0, 'Revealing video must not scroll the desktop title area');
    assert.equal(await page.evaluate(() => document.scrollingElement.scrollTop), 0);
    await page.locator('.player-layout').evaluate((element) => { element.scrollTop = 100; });
    await collapse.focus();
    await page.keyboard.press('Enter');
    assert.equal(await history.isHidden(), true);
    assert.equal((await titlebar.boundingBox()).y, 0);
  }

  await page.evaluate(() => {
    document.querySelector('#account-label').hidden = true;
    document.querySelector('#account-sign-out').hidden = true;
    document.querySelector('#account-google-button').hidden = false;
    document.querySelector('#google-connection-hint').hidden = true;
    document.querySelector('#youtube-connection-hint').hidden = true;
  });
  await page.locator('#btn-hist').click();
  const signedOut = await page.evaluate(() => {
    const collapse = document.querySelector('#history-window .pane-minimize').getBoundingClientRect();
    return ['.title-bar-help', '#account-google-button button', '#desktop-update-status', '#youtube-login',
      '#youtube-settings'].map((selector) => {
      const element = document.querySelector(`#desktop-titlebar ${selector}`);
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return { selector, left: rect.left, right: rect.right, width: rect.width,
        usable: hit === element || element.contains(hit), collapseLeft: collapse.left };
    });
  });
  for (const [index, control] of signedOut.entries()) {
    assert.ok(control.width > 0 && control.usable && control.right <= control.collapseLeft, JSON.stringify(signedOut));
    if (index) assert.ok(control.left >= signedOut[index - 1].right, JSON.stringify(signedOut));
  }
  await page.evaluate(() => document.querySelector('.winamp-container').requestFullscreen());
  await page.waitForFunction(() => document.fullscreenElement === document.querySelector('.winamp-container'));
  assert.equal(await collapse.evaluate((button) => getComputedStyle(button).position), 'absolute');
  await page.evaluate(() => document.exitFullscreen());
  await page.waitForFunction(() => !document.fullscreenElement);
  assert.equal(await collapse.evaluate((button) => getComputedStyle(button).position), 'fixed');
  await collapse.click();

  await page.setViewportSize({ width: 1000, height: 900 });
  const skin = zipSync({ 'pledit.txt': strToU8('[Text]\nNormalBG=#123456\n') });
  await page.locator('#skin-file').setInputFiles({ name: 'test.wsz', mimeType: 'application/zip', buffer: Buffer.from(skin) });
  await page.waitForFunction(() => document.documentElement.classList.contains('skin-active'));
  await page.locator('#skin-menu-toggle').click();
  await page.locator('#btn-hist').click();
  assert.equal((await titlebar.boundingBox()).y, 0);
  assert.equal(await collapse.evaluate((button) => {
    const rect = button.getBoundingClientRect();
    return getComputedStyle(button).position === 'fixed'
      && document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) === button;
  }), true);
  await collapse.click();
  assert.equal(await history.isHidden(), true);

  const web = await browser.newPage({ viewport: { width: 1000, height: 900 } });
  await web.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await web.goto(origin);
  await web.locator('#btn-hist').click();
  const webCollapse = web.locator('#history-window .pane-minimize');
  assert.equal(await webCollapse.evaluate((button) => getComputedStyle(button).position), 'absolute');
  await webCollapse.click();
  assert.equal(await web.locator('#history-window').isHidden(), true);
  await web.close();
});

test('desktop floats VID and pauses playback when the player is not visible', async (t) => {
  const origin = await serve(t, async (req, res) => {
    if (req.url === '/ErAudio.json') return res.writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ historySync: { endpoint: origin, googleClientId: 'test.apps.googleusercontent.com' } }));
    if (req.url === '/web') {
      return res.writeHead(200, { 'Content-Type': 'text/html' })
        .end(await readFile(new URL('../index.html', import.meta.url), 'utf8'));
    }
    if (req.url === '/') {
      const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
      return res.writeHead(200, { 'Content-Type': 'text/html' }).end(html.replace(
        '<script src="app.js" defer></script>',
        '<link rel="stylesheet" href="desktop.css"><script src="updates/desktop.js" defer></script><script src="desktop.js" defer></script><script src="app.js" defer></script>',
      ));
    }
    const asset = {
      '/desktop.css': ['desktop/desktop.css', 'text/css'],
      '/desktop.js': ['desktop/desktop.js', 'text/javascript'],
    }[req.url] || assets.get(req.url);
    if (!asset) return res.writeHead(404).end();
    const [file, type] = asset;
    res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
  });
  const browser = await chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
  await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    window.confirm = () => false;
    window.supportLinks = [];
    window.__TAURI__ = { core: { invoke: async (command, args) => {
      if (command === 'desktop_google_sign_in') throw new Error('test sign-in failure');
      if (command === 'desktop_titlebar_ready') return true;
      if (command === 'desktop_take_taskbar_update_request') return { requested: false, registration_error: null };
      if (command === 'desktop_event' && window.failDesktopLogging) throw new Error('test logging failure');
      if (command === 'desktop_open_support_link') {
        window.supportLinks.push(args.link);
        if (window.failSupportLink) throw new Error('test browser failure');
      }
      return command === 'desktop_check_updates' ? '2.1.1' : undefined;
    } } };
  });
  await page.goto(origin);
  const dismissConnectionHints = async () => {
    for (const name of ['youtube', 'google']) {
      const hint = page.locator(`#${name}-connection-hint`);
      if (await hint.isVisible()) await hint.locator('.connection-hint-dismiss').click();
    }
  };
  const desktopTitlebar = page.locator('#desktop-titlebar');
  await desktopTitlebar.waitFor({ state: 'visible' });
  assert.equal(await desktopTitlebar.locator('.title-bar-brand').textContent(), 'ErAudio');
  assert.equal(await page.locator('.main-window > .title-bar').count(), 0);
  const titleBounds = await desktopTitlebar.boundingBox();
  const playerBounds = await page.locator('.main-window').boundingBox();
  assert.equal(titleBounds.height, 32);
  assert.deepEqual(await desktopTitlebar.evaluate((element) => {
    const style = getComputedStyle(element);
    return [style.backgroundColor, style.backgroundImage];
  }), ['rgb(39, 39, 47)', 'none']);
  assert.ok(playerBounds.y >= titleBounds.y + titleBounds.height);
  assert.ok(playerBounds.y + playerBounds.height <= 900);
  const playerResize = page.locator('#player-resize');
  await playerResize.press('ArrowUp');
  assert.equal((await page.locator('.main-window').boundingBox()).height, 858);
  await playerResize.dblclick();
  assert.equal((await page.locator('.main-window').boundingBox()).height, 868);
  assert.equal((await desktopTitlebar.boundingBox()).height, 32);
  assert.equal(await page.locator('#history-window .pane-minimize').getAttribute('aria-label'),
    'Collapse listening history panel');
  const updateStatus = page.locator('#desktop-update-status');
  assert.equal(await updateStatus.textContent(), '↻');
  assert.match(await updateStatus.getAttribute('aria-label'), /update available.*select to install.*2\.1\.1/i);
  assert.equal(await updateStatus.getAttribute('data-tooltip'), await updateStatus.getAttribute('aria-label'));
  assert.equal(await updateStatus.evaluate((element) => getComputedStyle(element).color), 'rgb(99, 237, 120)');
  assert.equal(await updateStatus.evaluate((element) => element.parentElement.id === 'desktop-titlebar'
    && element.previousElementSibling.id === 'account-controls'), true);
  await page.locator('#account-google-button button').waitFor({ state: 'visible' });
  const longestDragArea = await desktopTitlebar.evaluate((titlebar) => {
    const bounds = titlebar.getBoundingClientRect();
    let longest = 0;
    let run = 0;
    for (let x = Math.ceil(bounds.left); x < bounds.right - 156; x++) {
      let element = document.elementFromPoint(x, bounds.top + bounds.height / 2);
      let draggable = false;
      while (element) {
        const region = getComputedStyle(element).webkitAppRegion;
        if (region === 'no-drag') break;
        if (region === 'drag') draggable = true;
        if (element === titlebar) break;
        element = element.parentElement;
      }
      run = draggable ? run + 1 : 0;
      longest = Math.max(longest, run);
    }
    return longest;
  });
  assert.ok(longestDragArea >= 100, `Expected an easy-to-grab title area, got ${longestDragArea}px`);
  await page.locator('#account-google-button button').click();
  await page.waitForFunction(() => document.querySelector('#login-notice-message').textContent.includes('test sign-in failure'));
  assert.equal(await page.locator('.main-window > #login-notice').isVisible(), true);
  await dismissConnectionHints();
  if (await page.locator('#event-notice').isVisible()) await page.locator('#event-dismiss').click();
  assert.equal(await page.locator('.site-footer').count(), 0);
  assert.equal(await page.locator('#event-notice').isVisible(), false);
  await desktopTitlebar.locator('.title-bar-help').click();
  assert.deepEqual(await page.evaluate(() => window.supportLinks), ['documentation']);
  await page.locator('#about-open').click();
  assert.match(await page.locator('#about-dialog').textContent(), /audio-first YouTube player/);
  await page.getByRole('link', { name: 'Eric Angleton' }).click();
  assert.deepEqual(await page.evaluate(() => window.supportLinks), ['documentation', 'creator']);
  await page.getByRole('link', { name: 'Privacy Policy' }).click();
  assert.deepEqual(await page.evaluate(() => window.supportLinks), ['documentation', 'creator', 'privacy']);
  await page.evaluate(() => { window.failSupportLink = true; });
  await page.getByRole('link', { name: 'Privacy Policy' }).click();
  await page.locator('#about-dialog .open-dialog-error').waitFor({ state: 'visible' });
  assert.match(await page.locator('#about-dialog .open-dialog-error').textContent(), /test browser failure/);
  await page.locator('#about-close').click();
  assert.match(await page.locator('#event-status').textContent(), /test browser failure/);
  await page.locator('#event-dismiss').click();
  assert.equal(await page.locator('#event-notice').isVisible(), false);
  await page.evaluate(() => { window.failSupportLink = false; });
  const scrollLayout = page.locator('.player-layout');
  await page.locator('#btn-vid').click();
  await page.waitForFunction(() => {
    const layout = document.querySelector('.player-layout');
    return layout.scrollHeight > layout.clientHeight;
  });
  const scrollBounds = await scrollLayout.boundingBox();
  const settleScroll = () => scrollLayout.evaluate((element) => new Promise((resolve) => {
    let last = element.scrollTop;
    let stable = 0;
    const sample = () => {
      const top = element.scrollTop;
      stable = top === last ? stable + 1 : 0;
      last = top;
      if (stable === 4) resolve(top);
      else requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  }));
  assert.equal(scrollBounds.y, 32);
  assert.equal(await scrollLayout.evaluate((element) => element.offsetWidth - element.clientWidth), 14);
  await page.mouse.click(scrollBounds.x + scrollBounds.width - 7, scrollBounds.y + scrollBounds.height - 7);
  await page.waitForFunction(() => document.querySelector('.player-layout').scrollTop > 0);
  const downTop = await settleScroll();
  assert.ok(downTop > 0 && downTop < 200,
    'The down arrow should scroll a line, not jump a page');
  assert.equal((await desktopTitlebar.boundingBox()).y, 0);
  await page.mouse.click(scrollBounds.x + scrollBounds.width - 7, scrollBounds.y + 7);
  await page.waitForFunction((previous) => document.querySelector('.player-layout').scrollTop < previous, downTop);
  assert.ok(await settleScroll() <= 1, 'The up arrow should return to the top within native scroll rounding');
  await page.locator('#btn-vid').click();
  await page.evaluate(() => { window.failDesktopLogging = true; window.ErAudioDesktop.playbackState(1); });
  await page.locator('.main-window > #desktop-log-warning').waitFor({ state: 'visible' });
  const skin = zipSync({ 'pledit.txt': strToU8('[Text]\nNormalBG=#123456\n') });
  await page.locator('#skin-file').setInputFiles({ name: 'test.wsz', mimeType: 'application/zip', buffer: Buffer.from(skin) });
  await page.waitForFunction(() => document.documentElement.classList.contains('skin-active'));
  assert.equal(await desktopTitlebar.isVisible(), true);
  assert.equal(await desktopTitlebar.locator('#account-controls').count(), 1);
  assert.equal(await page.locator('#skin-menu .title-bar').count(), 0);
  assert.equal(await page.locator('.winamp-container > #login-notice').isVisible(), true);
  assert.equal(await page.locator('.winamp-container > #desktop-log-warning').isVisible(), true);
  await page.evaluate(() => {
    document.querySelector('#desktop-log-warning').remove();
    window.ErAudioDesktop.playbackState(1);
  });
  await page.locator('.winamp-container > #desktop-log-warning').waitFor({ state: 'visible' });
  assert.equal(await page.locator('.main-window').evaluate((element) => element.getBoundingClientRect().height), 116);
  await page.locator('#skin-menu-toggle').click();
  const skinMenu = page.locator('#skin-menu');
  assert.equal(await skinMenu.locator('#about-open').count(), 1);
  const menuBounds = await skinMenu.boundingBox();
  const skinnedBounds = await page.locator('.main-window').boundingBox();
  const buttonBounds = await page.locator('#skin-menu-toggle').boundingBox();
  const videoBounds = await page.locator('#video-window').boundingBox();
  assert.ok(menuBounds.x >= skinnedBounds.x + skinnedBounds.width);
  assert.equal(menuBounds.y, buttonBounds.y);
  assert.ok(menuBounds.y + menuBounds.height <= videoBounds.y);
  assert.ok(await skinMenu.evaluate((element) => element.scrollHeight > element.clientHeight),
    'The nearby menu should scroll instead of moving below the video');
  await skinMenu.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await page.waitForFunction(() => document.querySelector('#skin-menu').scrollTop > 0);
  assert.equal(await skinMenu.isVisible(), true);
  await page.locator('#skin-reset').click();
  await page.waitForFunction(() => !document.documentElement.classList.contains('skin-active'));
  assert.equal(await page.locator('.main-window > #login-notice').isVisible(), true);
  assert.equal(await page.locator('.main-window > #desktop-log-warning').isVisible(), true);
  await page.evaluate(() => { window.failDesktopLogging = false; });

  await page.locator('#skin-file').setInputFiles({ name: 'test.wsz', mimeType: 'application/zip', buffer: Buffer.from(skin) });
  await page.waitForFunction(() => document.documentElement.classList.contains('skin-active'));
  await page.evaluate(() => { window.beforeSkinReload = true; });
  let restoredBeforeDesktop = false;
  await page.route(`${origin}/desktop.js`, async (route) => {
    try {
      await page.waitForFunction(() => !window.beforeSkinReload
        && document.documentElement.classList.contains('skin-active'), null, { timeout: 5000 });
      restoredBeforeDesktop = true;
    } finally {
      await route.continue();
    }
  });
  await page.reload();
  await page.unroute(`${origin}/desktop.js`);
  assert.equal(restoredBeforeDesktop, true);
  await desktopTitlebar.waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.documentElement.classList.contains('skin-active'));
  assert.equal(await page.locator('body > #desktop-titlebar').count(), 1);
  assert.equal(await page.locator('#skin-menu .title-bar').count(), 0);
  assert.equal(await page.locator('.winamp-container > #login-notice').count(), 1);
  await desktopTitlebar.locator('#youtube-settings').click();
  assert.equal(await page.locator('#credentials-dialog').isVisible(), true);
  await page.locator('#credentials-cancel').click();
  await dismissConnectionHints();
  await page.setViewportSize({ width: 480, height: 900 });
  await page.locator('#skin-menu-toggle').click();
  const narrowMenu = await skinMenu.boundingBox();
  const narrowVideo = await page.locator('#video-window').boundingBox();
  assert.ok(narrowMenu.x >= 0 && narrowMenu.x + narrowMenu.width <= 480);
  assert.ok(narrowMenu.y + narrowMenu.height <= narrowVideo.y);
  await page.locator('#btn-video').click();
  await page.locator('#video-minimize').click();
  const config = JSON.parse(await readFile(new URL('../desktop/src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
  const { minWidth, minHeight } = config.app.windows.find((window) => window.label === 'main');
  await page.setViewportSize({ width: minWidth, height: minHeight });
  await page.locator('#video-floating-title').focus();
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowDown');
  const compactLayout = await page.evaluate(() => {
    const skin = document.querySelector('.main-window').getBoundingClientRect();
    const video = document.querySelector('#video-window').getBoundingClientRect();
    const player = document.querySelector('#yt-player').getBoundingClientRect();
    return {
      skin: { left: skin.left, right: skin.right, top: skin.top, bottom: skin.bottom, width: skin.width, height: skin.height },
      video: { left: video.left, right: video.right, top: video.top, bottom: video.bottom },
      player: { width: player.width, height: player.height },
      visible: playerVisible(),
    };
  });
  assert.equal(compactLayout.skin.width, 275);
  assert.equal(compactLayout.skin.height, 116);
  assert.ok(compactLayout.skin.left >= 0 && compactLayout.skin.right <= minWidth);
  assert.ok(compactLayout.skin.top >= 32 && compactLayout.skin.bottom <= minHeight);
  assert.ok(compactLayout.video.left >= 0 && compactLayout.video.right <= minWidth);
  assert.ok(compactLayout.video.bottom <= minHeight,
    `The minimum floating video should fit in the window: ${JSON.stringify(compactLayout)}`);
  assert.equal(compactLayout.player.width, 356);
  assert.ok(compactLayout.player.height >= 200);
  assert.equal(compactLayout.visible, true);
  await page.locator('#skin-menu-toggle').click();
  assert.equal(await skinMenu.isHidden(), true);
  assert.match(await page.locator('#playback-warning').textContent(), /Move or reduce the video, or enlarge the window/);
  await page.setViewportSize({ width: minWidth, height: 500 });
  await page.locator('#video-floating-title').focus();
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowDown');
  await page.locator('#skin-menu-toggle').click();
  const compactMenu = await skinMenu.boundingBox();
  assert.ok(compactMenu.x >= 0 && compactMenu.x + compactMenu.width <= minWidth);
  const repositionedVideo = await page.locator('#video-window').boundingBox();
  assert.ok(compactMenu.y + compactMenu.height <= repositionedVideo.y);
  await page.locator('#skin-reset').click();
  await page.waitForFunction(() => !document.documentElement.classList.contains('skin-active'));
  assert.equal(await page.locator('body > #desktop-titlebar').count(), 1);
  assert.equal(await page.locator('.main-window > .title-bar').count(), 0);
  await page.setViewportSize({ width: 1000, height: 900 });
  await page.locator('#video-expand').click();

  await updateStatus.hover();
  assert.equal(await updateStatus.evaluate((element) => element.closest('[title]')?.getAttribute('title') ?? null), null);
  assert.equal(await updateStatus.evaluate((element) => getComputedStyle(element, '::after').visibility), 'visible');
  await page.keyboard.press('Tab');
  await updateStatus.focus();
  assert.equal(await updateStatus.evaluate((element) => getComputedStyle(element, '::after').visibility), 'visible');
  await page.evaluate(() => {
    document.querySelector('#account-controls').hidden = false;
    const account = document.querySelector('#account-label');
    account.hidden = false;
    account.textContent = 'a-long-account-name@example.com';
    document.querySelector('#account-google-button').hidden = true;
    document.querySelector('#account-sign-out').hidden = false;
    document.querySelector('#youtube-login-label').textContent = 'A long YouTube channel name';
  });
  for (const width of [minWidth, 1000]) {
    await page.setViewportSize({ width, height: 900 });
    const titleLayout = await page.evaluate(() => {
      const selectors = ['.title-bar-help', '.title-bar-brand', '#account-label', '#account-sign-out',
        '#desktop-update-status', '#youtube-login', '#youtube-settings'];
      const title = document.querySelector('#desktop-titlebar').getBoundingClientRect();
      const status = document.querySelector('#desktop-update-status');
      const statusRect = status.getBoundingClientRect();
      const tooltipStyle = getComputedStyle(status, '::after');
      const tooltipWidth = parseFloat(tooltipStyle.width) + parseFloat(tooltipStyle.paddingLeft)
        + parseFloat(tooltipStyle.paddingRight) + parseFloat(tooltipStyle.borderLeftWidth)
        + parseFloat(tooltipStyle.borderRightWidth);
      return { title: { left: title.left, right: title.right - 156, height: title.height },
        tooltip: { left: statusRect.left + statusRect.width / 2 - tooltipWidth / 2,
          right: statusRect.left + statusRect.width / 2 + tooltipWidth / 2 },
        items: selectors.map((selector) => {
          const rect = document.querySelector(selector).getBoundingClientRect();
          return { selector, left: rect.left, right: rect.right, width: rect.width };
        }) };
    });
    assert.equal(titleLayout.title.height, 32, JSON.stringify(titleLayout));
    assert.ok(titleLayout.tooltip.left >= titleLayout.title.left && titleLayout.tooltip.right <= titleLayout.title.right,
      'update details should fit within the main window');
    for (const [index, item] of titleLayout.items.entries()) {
      assert.ok(item.width > 0 && item.left >= titleLayout.title.left && item.right <= titleLayout.title.right,
        `${item.selector} should remain visible within the title bar`);
      if (index) assert.ok(item.left >= titleLayout.items[index - 1].right,
        `${item.selector} should not overlap ${titleLayout.items[index - 1].selector}`);
    }
  }
  await page.evaluate(() => {
    document.querySelector('#account-label').hidden = true;
    document.querySelector('#account-sign-out').hidden = true;
    document.querySelector('#account-google-button').hidden = false;
    document.querySelector('#youtube-login-label').textContent = 'CONNECT YOUTUBE';
  });
  await page.setViewportSize({ width: minWidth, height: 900 });
  const signedOutLayout = await page.evaluate(() => {
    const title = document.querySelector('#desktop-titlebar').getBoundingClientRect();
    const selectors = ['.title-bar-help', '#account-google-button button', '#desktop-update-status', '#youtube-login',
      '#youtube-settings'];
    const items = selectors.map((selector) => {
      const element = document.querySelector(selector);
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return { selector, left: rect.left, right: rect.right, width: rect.width,
        usable: hit === element || element.contains(hit) };
    });
    return { height: title.height, right: title.right - 156, items };
  });
  assert.equal(signedOutLayout.height, 32, JSON.stringify(signedOutLayout));
  for (const [index, item] of signedOutLayout.items.entries()) {
    assert.ok(item.usable, `${item.selector} should remain reachable`);
    if (item.selector === '#youtube-login') assert.ok(item.width >= 24,
      `The YouTube control should be easy to click, got ${item.width}px`);
    assert.ok(item.right <= signedOutLayout.right, `${item.selector} must not cover the native caption buttons`);
    if (index) assert.ok(item.left >= signedOutLayout.items[index - 1].right,
      `${item.selector} should not overlap ${signedOutLayout.items[index - 1].selector}`);
  }
  await page.setViewportSize({ width: 1000, height: 900 });

  const toggle = page.locator('#btn-video');
  const video = page.locator('#video-window');
  assert.equal(await toggle.isVisible(), true);
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  assert.equal(await toggle.getAttribute('aria-disabled'), null);
  assert.equal(await video.getAttribute('aria-hidden'), 'false');
  assert.equal(await video.evaluate((element) => element.hidden || element.inert), false);
  assert.equal(await video.evaluate((element) => element.previousElementSibling.matches('.main-window')), true);
  await page.evaluate(() => {
    window.YT = { PlayerState: { PLAYING: 1, PAUSED: 2, BUFFERING: 3 } };
    window.desktopPlayerTest = { state: 2, plays: 0, pauses: 0, loads: [], cues: [] };
    ytReady = true;
    liveLevelAutoPrompted = true;
    playingTrack = { videoId: 'abcdefghijk' };
    ytPlayer = {
      getPlayerState: () => window.desktopPlayerTest.state,
      playVideo() { window.desktopPlayerTest.state = 1; window.desktopPlayerTest.plays++; },
      pauseVideo() { window.desktopPlayerTest.state = 2; window.desktopPlayerTest.pauses++; },
      loadVideoById(id) { window.desktopPlayerTest.loads.push(id); },
      cueVideoById(id) { window.desktopPlayerTest.cues.push(id); },
    };
  });
  const toggleBox = await toggle.boundingBox();
  await page.mouse.click(toggleBox.x + toggleBox.width / 2, toggleBox.y + toggleBox.height / 2);
  await toggle.focus();
  await page.keyboard.press('Enter');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  assert.equal(await video.evaluate((element) => element.hidden || element.inert), false);
  await page.evaluate(() => togglePlayback());
  assert.equal(await page.evaluate(() => window.desktopPlayerTest.plays), 1);
  await page.evaluate(() => document.querySelector('#btn-video').click());
  assert.equal(await page.evaluate(() => window.desktopPlayerTest.state), 1);
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  assert.equal(await video.evaluate((element) => element.classList.contains('video-floating')), true);
  assert.equal(await video.evaluate((element) => element.classList.contains('video-expanded')), true);
  assert.equal(await page.evaluate(() => playerVisible()), true);
  const floatingTitle = page.locator('#video-floating-title');
  let floatingBounds = await floatingTitle.boundingBox();
  await page.mouse.move(floatingBounds.x + 50, floatingBounds.y + 12);
  await page.mouse.down();
  await page.mouse.move(50, 0, { steps: 4 });
  await page.mouse.up();
  assert.equal((await video.boundingBox()).y, (await desktopTitlebar.boundingBox()).height);
  floatingBounds = await floatingTitle.boundingBox();
  await page.mouse.move(floatingBounds.x + 50, floatingBounds.y + 12);
  await page.mouse.down();
  await page.mouse.move(floatingBounds.x + 80, floatingBounds.y + 92, { steps: 4 });
  await page.mouse.up();
  assert.ok((await video.boundingBox()).y > floatingBounds.y,
    'The floating video should remain draggable after reaching the top edge');
  assert.equal(await page.evaluate(() => window.desktopPlayerTest.state), 1);
  await page.setViewportSize({ width: minWidth, height: minHeight });
  await page.waitForFunction(() => {
    const rect = document.querySelector('#video-window').getBoundingClientRect();
    return rect.top >= 32 && rect.bottom <= innerHeight;
  });
  const resizedVideo = await video.boundingBox();
  assert.ok(resizedVideo.y >= 32 && resizedVideo.y + resizedVideo.height <= minHeight,
    `The floating video must fit below the title area after resizing: ${JSON.stringify(resizedVideo)}`);
  assert.equal(await page.evaluate(() => playerVisible()), true);
  await page.setViewportSize({ width: 1000, height: 900 });
  await page.evaluate(() => {
    document.documentElement.classList.remove('desktop-custom-frame');
    positionFloatingVideo(0, 0);
    document.documentElement.classList.add('desktop-custom-frame');
    window.dispatchEvent(new Event('eraudio-desktop-titlebar-ready'));
  });
  assert.equal((await video.boundingBox()).y, 32, 'Late titlebar setup should move an existing floating video below it');
  await page.evaluate(() => {
    Object.defineProperty(document, 'fullscreenElement', { value: document.querySelector('.winamp-container'), configurable: true });
    document.dispatchEvent(new Event('fullscreenchange'));
    positionFloatingVideo(0, 0);
  });
  assert.equal((await video.boundingBox()).y, 0, 'Fullscreen should not reserve the hidden desktop title area');
  await page.evaluate(() => {
    delete document.fullscreenElement;
    document.dispatchEvent(new Event('fullscreenchange'));
  });
  assert.equal((await video.boundingBox()).y, 32, 'Leaving fullscreen should restore the desktop title-area boundary');
  await page.locator('#video-minimize').click();
  assert.equal(await video.evaluate((element) => element.classList.contains('video-expanded')), false);
  assert.equal(await page.evaluate(() => window.desktopPlayerTest.state), 1);
  await page.locator('#btn-hist').click();
  await page.locator('#video-expand').click();
  await page.waitForTimeout(100);
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => playerVisible()), true);
  assert.equal((await desktopTitlebar.boundingBox()).y, 0, 'Returning video to its pane must keep the title area visible');
  assert.equal(await page.evaluate(() => document.scrollingElement.scrollTop), 0);
  assert.equal(await page.evaluate(() => window.desktopPlayerTest.state), 1);
  await page.getByRole('button', { name: 'Collapse listening history panel' }).click();
  await page.evaluate(() => document.querySelector('#btn-video').click());
  await page.evaluate(() => window.dispatchEvent(new Event('eraudio-window-minimized')));
  assert.equal(await page.evaluate(() => window.desktopPlayerTest.state), 2);
  await page.evaluate(() => togglePlayback());
  assert.equal(await page.evaluate(() => window.desktopPlayerTest.state), 1);
  await page.locator('#video-close').click();
  assert.equal(await page.evaluate(() => window.desktopPlayerTest.state), 2);
  assert.equal(await video.evaluate((element) => element.hidden), true);
  await page.evaluate(() => togglePlayback());
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => window.desktopPlayerTest.state), 1);
  await page.evaluate(() => { window.desktopPlayerTest.plays = 1; window.desktopPlayerTest.pauses = 0; });
  const visibilityThreshold = await page.evaluate(() => {
    const player = document.querySelector('#yt-player');
    const original = player.getBoundingClientRect.bind(player);
    player.getBoundingClientRect = () => ({
      left: 0, right: 400, top: 0, bottom: 200, width: 400, height: 200,
    });
    const visible = playerVisible();
    player.getBoundingClientRect = () => ({
      left: -200, right: 200, top: 0, bottom: 200, width: 400, height: 200,
    });
    const halfVisible = playerVisible();
    player.getBoundingClientRect = () => ({
      left: -199, right: 201, top: 0, bottom: 200, width: 400, height: 200,
    });
    const overHalfVisible = playerVisible();
    player.getBoundingClientRect = original;
    return { visible, halfVisible, overHalfVisible };
  });
  assert.deepEqual(visibilityThreshold, { visible: true, halfVisible: false, overHalfVisible: true });
  await page.evaluate(() => window.dispatchEvent(new Event('eraudio-window-minimized')));
  assert.equal(await page.evaluate(() => window.desktopPlayerTest.pauses), 1);
  await page.evaluate(() => togglePlayback());
  assert.equal(await page.evaluate(() => window.desktopPlayerTest.plays), 2);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    delete document.hidden;
  });
  assert.equal(await page.evaluate(() => window.desktopPlayerTest.state), 2);
  await page.evaluate(() => togglePlayback());
  await page.evaluate(() => document.querySelector('#history-manage-dialog').showModal());
  await page.waitForFunction(() => window.desktopPlayerTest.state === 2);
  await page.evaluate(() => document.querySelector('#history-manage-dialog').close());
  await page.evaluate(() => togglePlayback());
  await page.evaluate(() => document.querySelector('.player-layout').scrollTo(0, 0));
  await page.waitForFunction(() => document.querySelector('#video-window').classList.contains('video-floating'));
  assert.equal(await page.evaluate(() => window.desktopPlayerTest.state), 1);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  assert.equal(await page.evaluate(() => window.desktopPlayerTest.state), 2);
  await page.evaluate(() => {
    playTrack(null, { videoId: 'lmnopqrstuv', title: 'Next', duration: '--:--' }, undefined, { automatic: true });
  });
  await page.evaluate(() => { delete document.hidden; });
  assert.deepEqual(await page.evaluate(() => window.desktopPlayerTest.loads), []);
  assert.deepEqual(await page.evaluate(() => window.desktopPlayerTest.cues), ['lmnopqrstuv']);
  assert.equal(await page.locator('#playback-warning').isHidden(), false);
  assert.match(await page.locator('#playback-warning').textContent(), /show the youtube player/i);

  const browserPage = await browser.newPage();
  await browserPage.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await browserPage.goto(`${origin}/web`);
  assert.equal(await browserPage.locator('#btn-video').getAttribute('aria-pressed'), 'true');
  assert.equal(await browserPage.locator('#video-window').evaluate((element) => element.hidden || element.inert), false);
  await browserPage.locator('#btn-video').click();
  await browserPage.evaluate(() => positionFloatingVideo(0, 0));
  assert.equal((await browserPage.locator('#video-window').boundingBox()).y, 0,
    'The browser player should retain its existing top-edge placement');
});

for (const [name, engine] of [['Chromium', chromium], ['Firefox', firefox]]) {
  test(`dynamic colors can be canceled and saved from the keyboard (${name})`, async (t) => {
    const origin = await serve(t, async (req, res) => {
      if (req.url === '/ErAudio.json') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
      const asset = assets.get(req.url);
      if (!asset) return res.writeHead(404).end();
      const [file, type] = asset;
      res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
    });
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 400, height: 650 } });
    await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(origin);
    const colors = page.getByRole('checkbox', { name: 'DYNAMIC COLORS' });
    const open = () => page.locator('#visualizer-play').press('Shift+F10');
    await open();
    assert.equal(await colors.isChecked(), true);
    await colors.focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:spectrum-colors')), 'false');
    await colors.press('Escape');
    assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:spectrum-colors')), 'true');
    await open();
    await colors.uncheck();
    await page.locator('#timer-display').click();
    await page.reload();
    await open();
    assert.equal(await colors.isChecked(), false);
  });
}

test('unsupported desktop audio capture explains the unavailable visualizer without suggesting tab sharing', async (t) => {
  const origin = await serve(t, async (req, res) => {
    if (req.url === '/ErAudio.json') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    const asset = assets.get(req.url);
    if (!asset) return res.writeHead(404).end();
    const [file, type] = asset;
    res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    window.captureRequests = 0;
    Object.defineProperty(navigator, 'mediaDevices', { value: {
      setCaptureHandleConfig() {},
      getDisplayMedia() { window.captureRequests++; return new Promise(() => {}); },
    } });
    window.ErAudioDesktop = { playbackState() {}, playbackError() {} };
  });
  await page.goto(origin);
  assert.match(await page.locator('#live-level-status').textContent(), /Desktop audio capture is not available yet/);
  assert.equal(await page.locator('#live-level-share').isVisible(), false);
  assert.equal(await page.locator('#live-level-details').isVisible(), false);
  await page.evaluate(() => {
    window.YT = { PlayerState: { PLAYING: 1 } };
    ytReady = true;
    playingTrack = { videoId: 'abcdefghijk' };
    ytPlayer = { getPlayerState: () => 2, playVideo() { window.playbackStarted = true; } };
  });
  await page.locator('#visualizer-play').click();
  assert.equal(await page.evaluate(() => window.playbackStarted), true);
  assert.equal(await page.evaluate(() => window.captureRequests), 0);

  const browserPage = await browser.newPage();
  await browserPage.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await browserPage.addInitScript(() => Object.defineProperty(navigator, 'mediaDevices', { value: {} }));
  await browserPage.goto(origin);
  assert.match(await browserPage.locator('#live-level-status').textContent(), /Use a supported desktop browser/);
  assert.equal(await browserPage.locator('#live-level-share').isVisible(), true);
  assert.equal(await browserPage.locator('#live-level-details').isHidden(), true);
  await browserPage.getByRole('button', { name: 'Show visualizer audio sharing information' }).click();
  assert.equal(await browserPage.locator('#live-level-details').isVisible(), true);
});

test('desktop visualizer starts automatically and permits retry after capture failures', async (t) => {
  const origin = await serve(t, async (req, res) => {
    if (req.url === '/ErAudio.json') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    const asset = assets.get(req.url);
    if (!asset) return res.writeHead(404).end();
    const [file, type] = asset;
    res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    window.desktopCapture = { starts: 0, stops: 0, reads: 0, frames: 0, tabRequests: 0 };
    Object.defineProperty(navigator, 'mediaDevices', { value: {
      getDisplayMedia() { window.desktopCapture.tabRequests++; throw new Error('Unexpected tab sharing'); },
    } });
    window.ErAudioDesktop = {
      playbackState() {}, playbackError() {},
      async audioCaptureSupported() { return true; },
      async startAudioCapture() {
        window.desktopCapture.starts++;
        if (window.desktopCapture.failStart) throw new Error('Capture failed to start');
      },
      async stopAudioCapture() {
        window.desktopCapture.stops++;
        if (window.desktopCapture.holdStop) await new Promise((resolve) => { window.releaseCaptureStop = resolve; });
      },
      async readAudioCapture() {
        window.desktopCapture.reads++;
        if (window.desktopCapture.failRead) throw new Error('Capture failed');
        return new Float32Array([0.25, -0.25]).buffer;
      },
    };
    window.AudioContext = class {
      constructor() {
        this.sampleRate = 48000;
        this.state = 'running';
        this.destination = {};
        this.audioWorklet = { addModule: async () => {} };
      }
      createGain() { return { gain: { value: 1 }, connect() {} }; }
      createAnalyser() {
        return { fftSize: 0, connect() {}, get frequencyBinCount() { return this.fftSize / 2; },
          getFloatFrequencyData(bins) { bins.fill(-80); } };
      }
      async resume() {}
      async close() { this.state = 'closed'; }
    };
    window.AudioWorkletNode = class {
      constructor() {
        this.port = { postMessage: (data) => { window.desktopCapture.frames += data.byteLength / 8; } };
      }
      connect() {}
    };
  });
  await page.goto(origin);
  const enable = page.locator('#live-level-share');
  await page.waitForFunction(() => window.desktopCapture.frames > 0 && document.querySelector('#live-level-setup').hidden);
  assert.equal(await page.evaluate(() => window.desktopCapture.starts), 1);
  await page.evaluate(() => {
    window.YT = { PlayerState: { PLAYING: 1 } };
    ytReady = true;
    playingTrack = { videoId: 'abcdefghijk' };
    ytPlayer = { getPlayerState: () => 2, playVideo() { window.desktopCapture.playbackStarted = true; } };
  });
  await page.locator('#visualizer-play').click();
  assert.equal(await page.evaluate(() => window.desktopCapture.playbackStarted), true);
  assert.equal(await page.evaluate(() => window.desktopCapture.starts), 1);
  assert.equal(await page.locator('#live-level-setup').isHidden(), true);
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await page.waitForFunction(() => window.desktopCapture.stops > 0);
  const state = await page.evaluate(() => window.desktopCapture);
  assert.equal(state.starts, 1);
  assert.equal(state.stops, 1);
  assert.equal(state.tabRequests, 0);
  assert.ok(state.reads >= 1);
  await page.evaluate(() => { window.desktopCapture.failStart = true; });
  await enable.click();
  await page.waitForFunction(() => window.desktopCapture.stops === 2 && !document.querySelector('#live-level-share').disabled);
  assert.match(await page.locator('#live-level-status').textContent(), /could not start isolated desktop audio/i);
  assert.equal(await page.locator('#live-level-status').isVisible(), true);
  assert.equal(await page.locator('#live-level-help').getAttribute('aria-expanded'), 'true');
  assert.equal(await enable.textContent(), 'RETRY DESKTOP VISUALIZER');
  await page.evaluate(() => {
    window.desktopCapture.failStart = false;
    window.desktopCapture.failRead = true;
    window.desktopCapture.holdStop = true;
  });
  await enable.click();
  await page.waitForFunction(() => window.desktopCapture.stops === 3);
  assert.match(await page.locator('#live-level-status').textContent(), /stopped unexpectedly/i);
  assert.equal(await enable.isDisabled(), true);
  await page.evaluate(() => window.releaseCaptureStop());
  await page.waitForFunction(() => !document.querySelector('#live-level-share').disabled);
  assert.equal(await page.evaluate(() => window.desktopCapture.tabRequests), 0);

  const closingPage = await browser.newPage();
  await closingPage.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await closingPage.addInitScript(() => {
    window.captureStarts = 0;
    window.ErAudioDesktop = {
      playbackState() {}, playbackError() {},
      audioCaptureSupported() { return new Promise((resolve) => { window.finishSupportCheck = resolve; }); },
      async startAudioCapture() { window.captureStarts++; },
    };
  });
  await closingPage.goto(origin);
  await closingPage.evaluate(async () => {
    window.dispatchEvent(new Event('pagehide'));
    window.finishSupportCheck(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  assert.equal(await closingPage.evaluate(() => window.captureStarts), 0);

  const browserPage = await browser.newPage();
  await browserPage.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await browserPage.addInitScript(() => {
    window.browserCaptureRequests = 0;
    Object.defineProperty(navigator, 'mediaDevices', { value: {
      setCaptureHandleConfig() {},
      getDisplayMedia() { window.browserCaptureRequests++; return new Promise(() => {}); },
    } });
  });
  await browserPage.goto(origin);
  await browserPage.evaluate(() => {
    window.YT = { PlayerState: { PLAYING: 1 } };
    ytReady = true;
    playingTrack = { videoId: 'abcdefghijk' };
    ytPlayer = { getPlayerState: () => 2, playVideo() { window.browserPlaybackStarted = true; } };
  });
  await browserPage.locator('#visualizer-play').click();
  assert.equal(await browserPage.evaluate(() => window.browserPlaybackStarted), true);
  assert.equal(await browserPage.evaluate(() => window.browserCaptureRequests), 1);
});

test('desktop startup feeds the real audio worklet and visualizer without interaction', async (t) => {
  const origin = await serve(t, async (req, res) => {
    if (req.url === '/ErAudio.json') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    const asset = assets.get(req.url);
    if (!asset) return res.writeHead(404).end();
    const [file, type] = asset;
    res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
  });
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    window.captureStarts = 0;
    window.captureReads = 0;
    window.peakAt440 = -Infinity;
    const getFrequencies = AnalyserNode.prototype.getFloatFrequencyData;
    AnalyserNode.prototype.getFloatFrequencyData = function (bins) {
      getFrequencies.call(this, bins);
      if (this.fftSize === 32768) {
        const index = Math.round(440 * this.fftSize / this.context.sampleRate);
        window.peakAt440 = Math.max(window.peakAt440, bins[index]);
      }
    };
    window.ErAudioDesktop = {
      playbackState() {}, playbackError() {},
      async audioCaptureSupported() { return true; },
      async startAudioCapture() { window.captureStarts++; },
      async stopAudioCapture() {},
      async readAudioCapture() {
        const samples = new Float32Array(960 * 2);
        for (let frame = 0; frame < 960; frame++) {
          const value = 0.25 * Math.sin(2 * Math.PI * 440 * (window.captureReads * 960 + frame) / 48000);
          samples[frame * 2] = value;
          samples[frame * 2 + 1] = value;
        }
        window.captureReads++;
        return samples.buffer;
      },
    };
  });
  await page.goto(origin);
  await page.waitForFunction(() => document.querySelector('#live-level-setup').hidden && window.peakAt440 > -50);
  assert.equal(await page.evaluate(() => window.captureStarts), 1);
  assert.ok(await page.evaluate(() => window.captureReads > 1));
  await page.evaluate(() => {
    setVideoMode('small');
    positionFloatingVideo(0, innerHeight);
  });
  await page.locator('#visualizer-fullscreen').click();
  await page.getByRole('button', { name: 'Exit visualizer fullscreen' }).waitFor();
  await page.mouse.click(100, 100, { button: 'right' });
  const colors = page.getByRole('checkbox', { name: 'DYNAMIC COLORS' });
  assert.equal(await colors.isChecked(), true);
  const reads = await page.evaluate(() => window.captureReads);
  await colors.uncheck();
  await page.waitForFunction((previous) => window.captureReads > previous, reads);
  assert.notEqual(await page.evaluate(() => document.fullscreenElement), null);
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:spectrum-colors')), 'false');
  await colors.check();
});

test('beat-light switch shows its state and preserves BPM detection', { timeout: 20000 }, async (t) => {
  const origin = await serve(t, async (req, res) => {
    if (req.url === '/ErAudio.json') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    const asset = assets.get(req.url);
    if (!asset) return res.writeHead(404).end();
    const [file, type] = asset;
    res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 480 } });
  await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(origin);

  const light = page.locator('#beat-light');
  const state = () => light.locator('.beat-switch').evaluate((element) => ({
    label: getComputedStyle(element, '::after').content,
    background: getComputedStyle(element).backgroundImage,
    thumbLeft: getComputedStyle(element, '::before').left,
  }));
  assert.equal(await light.getAttribute('aria-pressed'), 'true');
  const on = await state();
  assert.equal(on.label, '"ON"');
  await page.evaluate(() => {
    playerIsPlaying = true;
    liveTempo.beatAt = () => ({ lit: true, boundary: 'beat', confidence: 'confirmed' });
    renderBeatLight(0);
  });
  assert.equal(await light.locator('.beat-lamp').evaluate((lamp) => lamp.parentElement.classList.contains('lit')), true);
  await light.focus();
  await page.keyboard.press('Enter');
  assert.equal(await light.getAttribute('aria-pressed'), 'false');
  assert.equal(await light.getAttribute('aria-label'), 'Beat light off. Turn on.');
  assert.equal(await light.evaluate((button) => button.classList.contains('lit')), false);
  const off = await state();
  assert.equal(off.label, '"OFF"');
  assert.notEqual(off.background, on.background);
  assert.notEqual(off.thumbLeft, on.thumbLeft);
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:beat-light')), 'false');
  assert.equal(await page.locator('#bpm-left-auto').isChecked(), true);
  assert.equal(await page.locator('#bpm-right-auto').isChecked(), true);
  const bounds = await light.boundingBox();
  const bpmBounds = await page.locator('#live-bpm').boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 320);
  assert.ok(bounds.x > bpmBounds.x && bounds.y < bpmBounds.y + bpmBounds.height);
  assert.ok(bounds.x + bounds.width > 280, 'switch remains on the right when the controls wrap');
  const switchBounds = await light.locator('.beat-switch').boundingBox();
  const indicator = page.locator('#shift-indicator');
  const indicatorBounds = await indicator.boundingBox();
  assert.equal(indicatorBounds.x, switchBounds.x);
  assert.equal(indicatorBounds.width, switchBounds.width);
  assert.ok(indicatorBounds.y >= switchBounds.y + switchBounds.height);
  assert.equal(indicatorBounds.y + indicatorBounds.height - switchBounds.y, 20,
    'switch and indicator occupy the original switch height');
  assert.equal(bounds.height, 26, 'the button retains its original height and click area');

  const tapsBefore = await page.evaluate(() => bpmTaps.get('live-bpm').length);
  await page.keyboard.down('ShiftLeft');
  assert.equal(await indicator.evaluate((element) => element.classList.contains('left-held')), true);
  assert.equal(await indicator.evaluate((element) => element.classList.contains('right-held')), false);
  const leftHighlight = await indicator.evaluate((element) => getComputedStyle(element).backgroundImage);
  await page.keyboard.up('ShiftLeft');
  assert.equal(await indicator.getAttribute('class'), 'shift-indicator');
  assert.equal(await page.evaluate(() => bpmTaps.get('live-bpm').length), tapsBefore + 1,
    'the Shift release still registers a BPM tap');
  await page.keyboard.down('ShiftRight');
  assert.equal(await indicator.evaluate((element) => element.classList.contains('right-held')), true);
  assert.notEqual(await indicator.evaluate((element) => getComputedStyle(element).backgroundImage), leftHighlight);
  await page.keyboard.down('ShiftLeft');
  assert.equal(await indicator.evaluate((element) => element.classList.contains('left-held')), true);
  // Playwright clears shiftKey when either Shift is released, even with the other held.
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keyup', {
    key: 'Shift', code: 'ShiftRight', shiftKey: true, bubbles: true,
  })));
  assert.equal(await indicator.evaluate((element) => element.classList.contains('left-held')), true);
  assert.equal(await indicator.evaluate((element) => element.classList.contains('right-held')), false);
  await page.keyboard.press('ArrowLeft');
  assert.equal(await indicator.getAttribute('class'), 'shift-indicator', 'a chord cancels the tap indication');
  await page.keyboard.up('ShiftRight');
  await page.keyboard.up('ShiftLeft');
  await page.keyboard.down('ShiftRight');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  assert.equal(await indicator.getAttribute('class'), 'shift-indicator', 'losing focus clears the indication');
  await page.keyboard.up('ShiftRight');
  assert.equal(await light.getAttribute('aria-pressed'), 'false', 'Shift feedback does not toggle the light');

  for (const [first, second] of [['ShiftLeft', 'ShiftRight'], ['ShiftRight', 'ShiftLeft']]) {
    const shiftEvent = (type, code, repeat = false, shiftKey = true) => page.evaluate(
      ({ type, code, repeat, shiftKey }) => window.dispatchEvent(new KeyboardEvent(type, {
        key: 'Shift', code, repeat, shiftKey, bubbles: true,
      })), { type, code, repeat, shiftKey });
    await shiftEvent('keydown', first);
    await shiftEvent('keydown', second, true);
    assert.equal(await indicator.evaluate((element) =>
      element.classList.contains('left-held') && element.classList.contains('right-held')), true,
    'a second physical Shift can arrive marked as a repeat');
    const pressTime = await page.evaluate((code) => pendingShiftTaps.get(code), second);
    await shiftEvent('keydown', second, true);
    assert.equal(await page.evaluate((code) => pendingShiftTaps.get(code), second), pressTime,
      'repeat events do not replace the original tap time');
    await page.keyboard.press('ArrowLeft');
    await shiftEvent('keydown', second, true);
    assert.equal(await indicator.getAttribute('class'), 'shift-indicator',
      'repeats cannot reactivate a cancelled tap');
    await shiftEvent('keyup', second, false, false);

    await shiftEvent('keydown', first);
    await shiftEvent('keydown', second, true);
    const taps = await page.evaluate(() => bpmTaps.get('live-bpm').length);
    // Some Windows browsers emit only the final release when both Shifts were held.
    await shiftEvent('keyup', second, false, false);
    assert.equal(await indicator.getAttribute('class'), 'shift-indicator',
      'the final release clears both halves even if the first release was omitted');
    assert.equal(await page.evaluate(() => pendingShiftTaps.size), 0);
    assert.equal(await page.evaluate(() => bpmTaps.get('live-bpm').length), taps + 1,
      'only the reported release adds a tap');
  }

  await page.reload();
  assert.equal(await light.getAttribute('aria-pressed'), 'false');
  assert.equal((await state()).label, '"OFF"');
  await light.click();
  assert.equal(await light.getAttribute('aria-pressed'), 'true');
  assert.equal((await state()).label, '"ON"');
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:beat-light')), 'true');
});

test('the interface fills the viewport while retaining usable controls in smaller windows', { timeout: 20000 }, async (t) => {
  const origin = await serve(t, async (req, res) => {
    if (req.url === '/ErAudio.json') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    const asset = assets.get(req.url);
    if (!asset) return res.writeHead(404).end();
    const [file, type] = asset;
    res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(origin);
  const documentationLink = page.getByRole('link', { name: 'Open ErAudio documentation on GitHub' });
  assert.equal(await documentationLink.isVisible(), true);
  assert.equal(await documentationLink.getAttribute('href'), 'https://github.com/angleton/ErAudio#readme');
  assert.equal(await documentationLink.getAttribute('target'), '_blank');
  assert.equal(await documentationLink.getAttribute('rel'), 'noopener noreferrer');
  assert.equal(await documentationLink.evaluate((element) => element.nextElementSibling?.classList.contains('title-bar-brand')), true);
  const identity = await documentationLink.evaluate((element) => {
    const logo = element.getBoundingClientRect();
    const brand = element.nextElementSibling.getBoundingClientRect();
    return { gap: brand.left - logo.right, aligned: logo.top < brand.bottom && logo.bottom > brand.top };
  });
  assert.deepEqual(identity, { gap: 4, aligned: true });
  const logo = documentationLink.locator('img');
  await logo.evaluate((image) => image.decode());
  assert.equal(await logo.getAttribute('alt'), '');
  assert.ok(await logo.evaluate((image) => image.naturalWidth > 0));
  assert.equal(await documentationLink.evaluate((element) => getComputedStyle(element).backgroundColor), 'rgba(0, 0, 0, 0)');
  await documentationLink.hover();
  assert.equal(await documentationLink.evaluate((element) => getComputedStyle(element).backgroundColor), 'rgba(0, 0, 0, 0)');

  const dimensions = () => page.evaluate(() => {
    const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
    return {
      width: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      height: document.documentElement.clientHeight,
      scrollHeight: document.documentElement.scrollHeight,
      app: { width: rect('.winamp-container').width, height: rect('.winamp-container').height },
      spectrum: rect('#live-spectrum').height,
      videos: rect('#playlist-list').height,
      history: rect('#history-list').height,
      timerFont: getComputedStyle(document.querySelector('#time-display')).fontSize,
    };
  });
  const normal = await dimensions();
  assert.equal(normal.app.width, normal.width);
  assert.equal(normal.scrollWidth, normal.width);
  assert.ok(normal.scrollHeight > normal.height);

  await page.setViewportSize({ width: 1100, height: 1100 });
  const taller = await dimensions();
  assert.ok(taller.spectrum > normal.spectrum + 250);
  assert.equal(taller.timerFont, normal.timerFont);
  assert.ok(taller.scrollHeight > taller.height);

  await page.getByRole('button', { name: 'YT', exact: true }).click();
  await page.getByRole('button', { name: 'TOP', exact: true }).click();
  const historyBox = await page.locator('#history-window').boundingBox();
  const mainBox = await page.locator('.main-window').boundingBox();
  const videosBox = await page.locator('#videos-window').boundingBox();
  assert.ok(historyBox.y + historyBox.height <= mainBox.y);
  assert.ok(mainBox.y + mainBox.height <= videosBox.y);
  assert.equal(await page.evaluate(() => Boolean(
    document.querySelector('#history-window').compareDocumentPosition(document.querySelector('.main-window'))
      & Node.DOCUMENT_POSITION_FOLLOWING,
  )), true);
  await page.setViewportSize({ width: 1100, height: 1600 });
  const tallerLists = await dimensions();
  assert.equal((await page.locator('.main-window').boundingBox()).height, 1600);
  assert.ok(tallerLists.videos > 0);
  assert.ok(tallerLists.history > 0);
  assert.ok(tallerLists.scrollHeight > tallerLists.height);
  await page.getByRole('button', { name: 'TOP', exact: true }).click();
  assert.equal(await page.locator('#history-window').isHidden(), true);
  await page.locator('#btn-hist').click();
  assert.equal(await page.locator('#history-window').isVisible(), true);

  await page.getByRole('button', { name: 'PL', exact: true }).click();
  await page.getByRole('button', { name: 'DJ', exact: true }).click();
  await page.getByRole('button', { name: 'TOP', exact: true }).click();
  await page.setViewportSize({ width: 320, height: 360 });
  await page.getByRole('button', { name: 'TOP', exact: true }).click();
  const historyTop = await page.locator('#history-window').evaluate((element) => element.getBoundingClientRect().top);
  assert.ok(historyTop >= 0 && historyTop < 10, 'opening TOP brings its top into view');
  const small = await dimensions();
  assert.equal(small.app.width, small.width);
  assert.equal(small.scrollWidth, small.width);
  assert.ok(small.scrollHeight > small.height);
  assert.equal(small.timerFont, normal.timerFont);
  const smallHistory = await page.locator('#history-window').boundingBox();
  const smallMain = await page.locator('.main-window').boundingBox();
  const smallDj = await page.locator('#pitchfork-window').boundingBox();
  const smallVideos = await page.locator('#videos-window').boundingBox();
  const smallChapters = await page.locator('#playlist-window').boundingBox();
  assert.ok(smallHistory.y + smallHistory.height <= smallMain.y);
  assert.ok(smallMain.y + smallMain.height <= smallDj.y);
  assert.ok(smallDj.y + smallDj.height <= smallVideos.y);
  assert.ok(smallVideos.y + smallVideos.height <= smallChapters.y);
  const lastControl = page.locator('#history-manage');
  await lastControl.scrollIntoViewIfNeeded();
  const box = await lastControl.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= small.width);
});

for (const [browserName, browserType] of [['Chromium', chromium], ['Firefox', firefox]]) {
test(`visualizer visibility toggle preserves the player size and controls in ${browserName}`, { timeout: 20000 }, async (t) => {
  const origin = await serve(t, async (req, res) => {
    if (req.url === '/ErAudio.json') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    const asset = assets.get(req.url);
    if (!asset) return res.writeHead(404).end();
    const [file, type] = asset;
    res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
  });
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
  await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(origin);

  const panel = page.locator('.main-window');
  const visualizer = page.locator('.spectrum-area');
  const handle = page.getByRole('button', { name: 'Resize main player vertically' });
  const minimize = page.getByRole('button', { name: 'Hide visualizer' });
  await minimize.click();
  assert.ok(await panel.evaluate((element) => element.offsetHeight) < 900);
  await page.getByRole('button', { name: 'Show visualizer', exact: true }).click();
  assert.equal(await panel.evaluate((element) => element.offsetHeight), 900);
  await handle.press('ArrowUp');
  const expandedHeight = await panel.evaluate((element) => element.offsetHeight);
  const expandedSpectrum = await visualizer.evaluate((element) => element.offsetHeight);
  const savedHeight = await page.evaluate(() => localStorage.getItem('eraudio:player-window-height'));
  await minimize.click();
  const restore = page.getByRole('button', { name: 'Show visualizer', exact: true });
  assert.equal(await restore.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('#live-spectrum').isHidden(), true);
  assert.equal(await page.locator('#visualizer-fullscreen').isHidden(), true);
  assert.equal(await visualizer.evaluate((element) => element.offsetHeight), 38);
  assert.ok(expandedSpectrum > 38);
  assert.ok(await panel.evaluate((element) => element.offsetHeight) < expandedHeight);
  for (const selector of ['#timer-display', '.marquee-container', '#live-level-setup', '.control-panel', '#player-resize']) {
    assert.equal(await page.locator(selector).isVisible(), true, selector);
  }
  const compactHeight = await panel.evaluate((element) => element.offsetHeight);
  await handle.press('ArrowDown');
  assert.ok(await panel.evaluate((element) => element.offsetHeight) > compactHeight);
  await handle.dblclick();
  assert.equal(await panel.evaluate((element) => element.offsetHeight), 900);
  assert.equal(await page.locator('#live-spectrum').isHidden(), true);
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:player-window-height')), savedHeight);
  await restore.press('Enter');
  assert.equal(await minimize.getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('#live-spectrum').isVisible(), true);
  assert.equal(await panel.evaluate((element) => element.offsetHeight), expandedHeight);
  assert.equal(await visualizer.evaluate((element) => element.offsetHeight), expandedSpectrum);
  await minimize.click();
  await page.reload();
  assert.equal(await minimize.getAttribute('aria-expanded'), 'true');
  assert.equal(await panel.evaluate((element) => element.offsetHeight), expandedHeight);
  await page.setViewportSize({ width: 320, height: 480 });
  await minimize.click();
  assert.equal(await visualizer.evaluate((element) => element.offsetHeight), 38);
  assert.equal(await page.locator('#live-spectrum').isHidden(), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await page.locator('#player-resize').scrollIntoViewIfNeeded();
  assert.equal(await page.locator('#player-resize').isVisible(), true);
  await restore.click();
  assert.equal(await minimize.getAttribute('aria-expanded'), 'true');
});

test(`the main player can be resized with open panes in ${browserName}`, { timeout: 20000 }, async (t) => {
  const origin = await serve(t, async (req, res) => {
    if (req.url === '/ErAudio.json') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    const asset = assets.get(req.url);
    if (!asset) return res.writeHead(404).end();
    const [file, type] = asset;
    res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
  });
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
  await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(origin);
  const panel = page.locator('.main-window');
  const handle = page.getByRole('button', { name: 'Resize main player vertically' });
  const height = () => panel.evaluate((element) => element.offsetHeight);
  assert.equal(await height(), 900);
  for (const id of ['btn-hist', 'btn-recent', 'btn-vid', 'btn-pl', 'btn-pf']) {
    await page.locator(`#${id}`).click();
    assert.equal(await height(), 900);
  }
  await handle.evaluate((element) => element.scrollIntoView({ block: 'center', inline: 'nearest' }));
  const grip = await handle.boundingBox();
  const x = grip.x + grip.width / 2;
  const y = grip.y + grip.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 120, { steps: 8 });
  await page.mouse.up();
  assert.equal(await height(), 780);
  await handle.evaluate((element) => element.scrollIntoView({ block: 'center', inline: 'nearest' }));
  const secondGrip = await handle.boundingBox();
  const secondX = secondGrip.x + secondGrip.width / 2;
  const secondY = secondGrip.y + secondGrip.height / 2;
  await page.mouse.move(secondX, secondY);
  await page.mouse.down();
  await page.evaluate(() => window.scrollBy(0, 70));
  await page.mouse.move(secondX, secondY - 20);
  await page.mouse.up();
  assert.equal(await height(), 760);
  await handle.press('ArrowDown');
  assert.equal(await height(), 770);
  await page.reload();
  assert.equal(await height(), 770);
  await page.setViewportSize({ width: 1000, height: 700 });
  assert.equal(await height(), 700);
  await page.setViewportSize({ width: 1000, height: 1100 });
  assert.equal(await height(), 770);
  for (let i = 0; i < 80; i++) await handle.press('ArrowUp');
  const minimum = await height();
  assert.ok(minimum < 770);
  await handle.press('ArrowUp');
  assert.equal(await height(), minimum);
  for (const selector of ['#live-level-setup', '.control-panel', '#player-resize']) {
    const [bounds, box] = await Promise.all([panel.boundingBox(), page.locator(selector).boundingBox()]);
    assert.ok(box.y >= bounds.y && box.y + box.height <= bounds.y + bounds.height, selector);
  }
  const otherPanes = page.locator('#history-window, #recent-window, #videos-window, #playlist-window, #pitchfork-window');
  const paneHeights = () => otherPanes.evaluateAll((panes) => panes.map((pane) => pane.getBoundingClientRect().height));
  const beforeExpansion = await paneHeights();
  await handle.dblclick();
  assert.equal(await height(), 1100);
  assert.deepEqual(await paneHeights(), beforeExpansion);
  assert.equal(await page.evaluate(() => window.innerHeight), 1100);
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:player-window-height')), '1100');
  await handle.press('ArrowUp');
  assert.equal(await height(), 1090);
  await handle.dblclick();
  await page.reload();
  assert.equal(await height(), 1100);
  await page.setViewportSize({ width: 360, height: 160 });
  assert.equal(await height(), 160);
  await page.locator('#btn-pf').scrollIntoViewIfNeeded();
  assert.ok(await panel.evaluate((element) => element.scrollTop > 0));
});
}

test('main-pane tooltips do not cause persistent scrollbars', { timeout: 20000 }, async (t) => {
  const origin = await serve(t, async (req, res) => {
    if (req.url === '/ErAudio.json') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    const asset = assets.get(req.url);
    if (!asset) return res.writeHead(404).end();
    const [file, type] = asset;
    res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
  await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(origin);
  const panel = page.locator('.main-window');
  const size = () => panel.evaluate((element) => ({
    height: element.offsetHeight, client: element.clientHeight, scroll: element.scrollHeight, top: element.scrollTop,
  }));
  const before = await size();
  assert.equal(before.scroll, before.client);
  const buttons = panel.locator('.control-panel .tooltip-target:not([hidden])');
  for (const button of await buttons.all()) {
    await button.hover();
    assert.equal(await button.evaluate((element) => getComputedStyle(element, '::after').visibility), 'visible');
    assert.equal((await size()).scroll, (await size()).client);
    await button.focus();
    assert.equal((await size()).scroll, (await size()).client);
  }
  await page.setViewportSize({ width: 1000, height: 180 });
  await page.locator('#btn-pf').scrollIntoViewIfNeeded();
  assert.ok((await size()).top > 0);
  await page.setViewportSize({ width: 1000, height: 900 });
  const restored = await size();
  assert.equal(restored.height, 900);
  assert.equal(restored.scroll, restored.client);
  assert.equal(restored.top, 0);
  await page.reload();
  assert.equal((await size()).height, 900);
  assert.equal((await size()).scroll, (await size()).client);
});

test('pane direction cues fit inside unchanged, accessible buttons', { timeout: 20000 }, async (t) => {
  const origin = await serve(t, async (req, res) => {
    if (req.url === '/ErAudio.json') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    const asset = assets.get(req.url);
    if (!asset) return res.writeHead(404).end();
    const [file, type] = asset;
    res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(origin);

  for (const [name, direction, position] of [['YT', 'down', 'below'], ['VID', 'down', 'below'],
    ['PL', 'down', 'below'], ['TOP', 'up', 'above'], ['HIST', 'side', 'sides'],
    ['DJ', 'down', 'below']]) {
    const button = page.getByRole('button', { name, exact: true });
    assert.ok((await button.getAttribute('data-tooltip')).endsWith(`(${position})`));
    const result = await button.evaluate((element, details) => {
      const label = element.querySelector('.pane-label');
      const actual = element.getBoundingClientRect();
      const clone = element.cloneNode(true);
      clone.removeAttribute('id');
      clone.textContent = details.name;
      element.parentElement.append(clone);
      const original = clone.getBoundingClientRect();
      clone.remove();
      const direction = label.querySelector('.pane-direction');
      const before = direction && getComputedStyle(direction, '::before');
      const after = direction && getComputedStyle(direction, '::after');
      const arrows = [...label.querySelectorAll('.pane-side-arrow')].map((arrow) => {
        const rect = arrow.getBoundingClientRect();
        return { left: rect.left, right: rect.right, hidden: arrow.getAttribute('aria-hidden'), text: arrow.textContent };
      });
      return {
        width: actual.width, height: actual.height, originalWidth: original.width, originalHeight: original.height,
        left: actual.left, right: actual.right, direction: direction?.className,
        directionHidden: direction?.getAttribute('aria-hidden'), line: before?.borderTopWidth,
        head: after?.content, arrows,
      };
    }, { name });
    assert.equal(result.width, result.originalWidth, `${name} width`);
    assert.equal(result.height, result.originalHeight, `${name} height`);
    if (direction === 'side') {
      assert.equal(result.arrows.length, 2);
      assert.deepEqual(result.arrows.map((arrow) => arrow.text), ['\u25c0', '\u25b6']);
      assert.ok(result.arrows.every((arrow) => arrow.hidden === 'true'
        && arrow.left >= result.left && arrow.right <= result.right));
    } else {
      assert.match(result.direction, new RegExp(`pane-direction-${direction}`));
      assert.equal(result.directionHidden, 'true');
      assert.equal(result.line, '1px');
      assert.equal(result.head, direction === 'up' ? '"\u25b2"' : '"\u25bc"');
    }
  }
});

test('a populated TOP list can shrink to one or two visible entries', { timeout: 20000 }, async (t) => {
  const origin = await serve(t, async (req, res) => {
    if (req.url === '/ErAudio.json') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    const asset = assets.get(req.url);
    if (!asset) return res.writeHead(404).end();
    const [file, type] = asset;
    res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(origin);
  await page.evaluate(async () => {
    await localHistoryReady;
    const now = Date.now();
    const videos = Array.from({ length: 12 }, (_, index) => ({
      videoId: `video${String(index).padStart(6, '0')}`,
      title: `Test video ${index + 1}`,
      duration: 60,
    }));
    await localHistory.importData({
      type: 'eraudio-listening-history', version: 1, videos,
      spans: videos.map(({ videoId }) => ({ videoId, start: 0, end: 30, playedAt: now })),
    });
  });

  const openTop = async () => {
    await page.getByRole('button', { name: 'TOP', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('#history-list [role="listitem"]').length === 12);
  };
  const panel = page.locator('#history-window');
  const handle = page.locator('#history-resize');
  const list = page.locator('#history-list');
  const visibleRows = () => list.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return [...element.children].filter((row) => {
      const { top, bottom } = row.getBoundingClientRect();
      return top >= bounds.top && bottom <= bounds.bottom;
    }).length;
  });
  await openTop();
  const before = await panel.boundingBox();
  assert.ok(await visibleRows() > 2);
  await handle.scrollIntoViewIfNeeded();
  const grip = await handle.boundingBox();
  const x = grip.x + grip.width / 2;
  const y = grip.y + grip.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, Math.max(1, y - before.height), { steps: 10 });
  await page.mouse.up();

  const rows = await visibleRows();
  assert.ok(rows >= 1 && rows <= 2, `expected 1 or 2 complete rows after shrinking, got ${rows}`);
  assert.equal(await list.evaluate((element) => element.scrollHeight > element.clientHeight), true);
  await page.locator('#history-manage').click({ trial: true });
  const compactHeight = (await panel.boundingBox()).height;
  await page.reload();
  await openTop();
  assert.equal((await panel.boundingBox()).height, compactHeight);
  await page.setViewportSize({ width: 1100, height: 1200 });
  assert.equal((await panel.boundingBox()).height, compactHeight);
  for (let i = 0; i < 8; i++) await handle.press('ArrowDown');
  assert.ok(await visibleRows() > rows);
});

test('starts idle and persists video additions and context-menu removals', { timeout: 20000 }, async (t) => {
  const origin = await serve(t, async (req, res) => {
    if (req.url === '/ErAudio.json') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    const asset = assets.get(req.url);
    if (!asset) return res.writeHead(404).end();
    const [file, type] = asset;
    res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    if (url.href !== 'https://www.youtube.com/iframe_api') return route.abort();
    return route.fulfill({
      contentType: 'text/javascript',
      body: `window.videoLoads = [];
        window.YT = { Player: class {
          constructor(id, options) { queueMicrotask(() => options.events.onReady()); }
          setVolume() {}
          setPlaybackRate() {}
          loadVideoById(videoId) { window.videoLoads.push(videoId); }
          getPlayerState() { return -1; }
        }, PlayerState: { PLAYING: 1, PAUSED: 2, CUED: 5 } };
        window.onYouTubeIframeAPIReady();`,
    });
  });
  async function checkIdle() {
    await page.waitForFunction(() => ytReady);
    assert.deepEqual(await page.evaluate(() => window.videoLoads), []);
    assert.match(await page.locator('#track-title').textContent(), /press .* to open a YouTube video/);
  }
  await page.goto(origin);
  await checkIdle();
  await page.getByRole('button', { name: 'YT', exact: true }).click();
  assert.equal(await page.locator('#playlist-list button').count(), 0);

  await page.getByRole('button', { name: 'Open a YouTube URL or video ID' }).click();
  await page.getByLabel('VIDEO URL OR ID').fill('abcdefghijk');
  await page.getByRole('button', { name: 'OPEN', exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.videoLoads), ['abcdefghijk']);
  await page.reload();
  await checkIdle();
  await page.getByRole('button', { name: 'YT', exact: true }).click();
  assert.equal(await page.locator('#playlist-list button').count(), 1);
  assert.equal(await page.locator('#playlist-list button').getAttribute('data-video-id'), 'abcdefghijk');

  await page.getByRole('button', { name: '+ ADD URL', exact: true }).click();
  await page.getByLabel('VIDEO URL OR ID').fill('lmnopqrstuv');
  await page.locator('#open-dialog [type="submit"]').click();
  const kept = page.locator('#playlist-list [data-video-id="abcdefghijk"]');
  const removed = page.locator('#playlist-list [data-video-id="lmnopqrstuv"]');
  await kept.click({ modifiers: ['Control'] });
  await removed.click({ button: 'right' });
  await page.keyboard.press('End');
  const remove = page.getByRole('menuitem', { name: 'REMOVE FROM VIDEOS' });
  assert.equal(await remove.evaluate((item) => item === document.activeElement), true);
  await page.keyboard.press('Enter');
  assert.equal(await removed.count(), 0);
  assert.equal(await kept.getAttribute('aria-pressed'), 'true');
  await page.reload();
  await page.getByRole('button', { name: 'YT', exact: true }).click();
  assert.equal(await removed.count(), 0);
  assert.equal(await kept.count(), 1);

  await page.locator('.vis-container').click({ button: 'right' });
  const spectrumBands = page.getByRole('slider', { name: 'FREQUENCY BANDS' });
  await spectrumBands.evaluate((input) => {
    input.value = '512';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  assert.equal(await page.locator('#spectrum-band-value').inputValue(), '512');
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:spectrum-bands')), '512');

  const spectrumBandNumber = page.getByRole('spinbutton', { name: 'Spectrum band count' });
  await spectrumBandNumber.fill('800');
  await spectrumBandNumber.press('Enter');
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:spectrum-bands')), '512');

  await page.locator('.vis-container').click({ button: 'right' });
  await spectrumBandNumber.fill('128');
  await spectrumBandNumber.press('Escape');
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:spectrum-bands')), '512');
  assert.match(await page.locator('#live-spectrum').getAttribute('aria-label'), /512 frequency bands/);

  await page.locator('.vis-container').click({ button: 'right' });
  await page.locator('body').click({ position: { x: 4, y: 4 } });
  assert.equal(await page.locator('#spectrum-settings').isHidden(), true);

  await page.reload();
  await page.locator('.vis-container').click({ button: 'right' });
  assert.equal(await page.locator('#spectrum-bands').inputValue(), '512');
  assert.match(await page.locator('#live-spectrum').getAttribute('aria-label'), /512 frequency bands/);

  await spectrumBandNumber.fill('8');
  await spectrumBandNumber.press('Enter');
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:spectrum-bands')), '8');
  await page.reload();
  await page.locator('.vis-container').click({ button: 'right' });
  assert.equal(await spectrumBands.inputValue(), '8');
  assert.match(await page.locator('#live-spectrum').getAttribute('aria-label'), /8 frequency bands/);
  await spectrumBandNumber.fill('7');
  await spectrumBandNumber.press('Enter');
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:spectrum-bands')), '8');

  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'DJ', exact: true }).click();
  await page.evaluate(() => showLiveTempo(128));
  const leftAuto = page.getByRole('checkbox', { name: 'Left BPM automatic detection' });
  const rightAuto = page.getByRole('checkbox', { name: 'Right BPM automatic detection' });
  assert.equal(await leftAuto.isChecked(), true);
  assert.equal(await rightAuto.isChecked(), true);
  assert.equal(await page.locator('#bpm-left').innerText(), '128\nAUTO');
  assert.equal(await page.locator('#bpm-right').innerText(), '128\nAUTO');
  await leftAuto.uncheck();
  assert.equal(await page.locator('#bpm-left').innerText(), '128\nMANUAL');
  assert.equal(await page.evaluate(() => bpmTaps.get('bpm-left').length), 0);
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:bpm-auto')), '["bpm-right"]');
  await leftAuto.check();
  assert.equal(await page.locator('#bpm-left').innerText(), '128\nAUTO');
  assert.equal(await page.evaluate(() => bpmTaps.get('bpm-left').length), 0);
  await page.locator('#bpm-left').click();
  assert.equal(await leftAuto.isChecked(), false);
  assert.equal(await page.locator('#bpm-left .pf-bpm-mode').textContent(), 'MANUAL');
  await page.evaluate(() => showLiveTempo(130));
  assert.equal(await page.locator('#bpm-left .pf-bpm-reading').textContent(), '128');
  assert.equal(await page.locator('#bpm-right .pf-bpm-reading').textContent(), '130');

  const clockStart = new Date();
  await page.clock.install({ time: clockStart });
  await page.clock.pauseAt(new Date(clockStart.getTime() + 1000));
  const tapAt = (id, at) => page.evaluate(({ id, at }) => {
    const originalNow = performance.now;
    performance.now = () => at;
    try {
      document.getElementById(id).click();
    } finally {
      performance.now = originalNow;
    }
  }, { id, at });
  await tapAt('bpm-left', 5000);
  await tapAt('bpm-left', 5500);
  const mainBpm = page.locator('#live-bpm');
  assert.equal(await mainBpm.textContent(), '120 BPM');
  assert.equal(await page.locator('#bpm-left .pf-bpm-reading').textContent(), '120');
  await page.evaluate(() => showLiveTempo(135));
  assert.equal(await mainBpm.textContent(), '120 BPM');
  assert.equal(await page.locator('#bpm-right .pf-bpm-reading').textContent(), '135');
  await page.evaluate(() => {
    playerIsPlaying = true;
    liveTempo.update(0, new Float32Array(3));
  });
  await tapAt('bpm-left', 6000);
  assert.equal(await page.evaluate(() => liveTempo.tempoHint), null);
  await tapAt('bpm-left', 6500);
  assert.equal(await page.evaluate(() => liveTempo.tempoHint?.bpm), 120);
  await tapAt('bpm-right', 7000);
  await tapAt('bpm-right', 7750);
  assert.equal(await mainBpm.textContent(), '80 BPM');
  assert.equal(await leftAuto.isChecked(), false);
  assert.equal(await rightAuto.isChecked(), false);
  assert.equal(await page.locator('#bpm-left .pf-bpm-reading').textContent(), '120');
  await page.clock.runFor(2999);
  assert.equal(await mainBpm.textContent(), '80 BPM');
  await page.clock.runFor(1);
  assert.equal(await mainBpm.textContent(), '-- BPM');
  assert.equal(await page.locator('#bpm-right').innerText(), '80\nMANUAL');
  await page.clock.fastForward(7001);
  assert.equal(await page.locator('#bpm-right').innerText(), '80\nMANUAL');
  assert.equal(await rightAuto.isChecked(), false);
  assert.equal(await page.locator('#bpm-left').innerText(), '120\nMANUAL');
  await rightAuto.focus();
  await page.keyboard.press('Enter');
  assert.equal(await rightAuto.isChecked(), true);
  assert.equal(await page.locator('#bpm-right').innerText(), '80\nAUTO');
  assert.equal(await page.locator('#bpm-left').innerText(), '120\nMANUAL');
  assert.equal(await page.evaluate(() => bpmTaps.get('bpm-right').length), 0);
  await page.evaluate(() => showLiveTempo(136));
  assert.equal(await page.locator('#bpm-right').innerText(), '136\nAUTO');
  await page.evaluate(() => showLiveTempo(135));

  await page.locator('#bpm-right').click({ button: 'right' });
  const rightMenu = page.getByRole('menu', { name: 'Right BPM counter' });
  assert.equal(await page.locator('.pf-bpm-editor').count(), 0);
  await rightMenu.getByRole('menuitem', { name: 'MANUAL' }).click();
  assert.equal(await rightAuto.isChecked(), false);
  assert.equal(await page.locator('#bpm-right').innerText(), '135\nMANUAL');
  assert.equal(await page.locator('#bpm-left').innerText(), '120\nMANUAL');
  assert.equal(await page.evaluate(() => bpmTaps.get('bpm-right').length), 0);
  await page.clock.fastForward(15000);
  assert.equal(await page.locator('#bpm-right').innerText(), '135\nMANUAL');
  await page.locator('#bpm-right').focus();
  await page.keyboard.press('Shift+F10');
  await rightMenu.getByRole('menuitem', { name: 'AUTO', exact: true }).press('Enter');
  assert.equal(await page.locator('#bpm-right').innerText(), '135\nAUTO');
  assert.equal(await page.locator('#bpm-left').innerText(), '120\nMANUAL');
  assert.equal(await page.locator('#bpm-right').evaluate((button) => button === document.activeElement), true);
  await page.evaluate(() => showLiveTempo(135));
  assert.equal(await mainBpm.textContent(), '135 BPM');

  await page.locator('#bpm-left').click({ button: 'right' });
  const leftMenu = page.getByRole('menu', { name: 'Left BPM counter' });
  await leftMenu.getByRole('menuitem', { name: 'AUTO', exact: true }).click();
  assert.equal(await page.locator('#bpm-left').innerText(), '120\nAUTO');
  assert.equal(await page.locator('#bpm-right').innerText(), '135\nAUTO');
  await page.locator('#bpm-left').click({ button: 'right' });
  await leftMenu.getByRole('menuitem', { name: 'MANUAL' }).click();
  assert.equal(await page.locator('#bpm-left').innerText(), '120\nMANUAL');
  assert.equal(await page.locator('#bpm-right').innerText(), '135\nAUTO');

  await page.locator('[data-pf="AC"]').click();
  assert.equal(await leftAuto.isChecked(), true);
  assert.equal(await rightAuto.isChecked(), true);
  assert.equal(await page.locator('#bpm-left .pf-bpm-mode').textContent(), 'AUTO');
  assert.equal(await page.locator('#bpm-right .pf-bpm-mode').textContent(), 'AUTO');

  await leftAuto.click({ button: 'right' });
  const autoMenu = page.getByRole('menu', { name: 'Both BPM counters' });
  await autoMenu.getByRole('menuitem', { name: 'AUTO OFF' }).click();
  assert.equal(await leftAuto.isChecked(), false);
  assert.equal(await rightAuto.isChecked(), false);
  assert.equal(await page.locator('#bpm-left').innerText(), '135\nMANUAL');
  assert.equal(await page.locator('#bpm-right').innerText(), '135\nMANUAL');
  assert.equal(await page.evaluate(() => bpmTaps.get('bpm-left').length + bpmTaps.get('bpm-right').length), 0);
  await tapAt('bpm-right', 10000);
  await tapAt('bpm-right', 10500);
  await page.evaluate(() => showLiveTempo(140));
  assert.equal(await page.locator('#bpm-left').innerText(), '135\nMANUAL');
  await rightAuto.check();
  assert.equal(await page.locator('#bpm-right').innerText(), '120\nAUTO');
  await leftAuto.focus();
  await page.keyboard.press('Shift+F10');
  await autoMenu.getByRole('menuitem', { name: 'AUTO ON' }).press('Enter');
  assert.equal(await leftAuto.isChecked(), true);
  assert.equal(await rightAuto.isChecked(), true);
  assert.equal(await page.locator('#bpm-left').innerText(), '135\nAUTO');
  assert.equal(await page.locator('#bpm-right').innerText(), '120\nAUTO');
  await page.evaluate(() => showLiveTempo(141));
  assert.equal(await page.locator('#bpm-left').innerText(), '141\nAUTO');
  assert.equal(await page.locator('#bpm-right').innerText(), '141\nAUTO');
  assert.equal(await leftAuto.evaluate((input) => input === document.activeElement), true);
  await rightAuto.click({ button: 'right' });
  await page.keyboard.press('Escape');
  assert.equal(await autoMenu.isHidden(), true);
  assert.equal(await rightAuto.evaluate((input) => input === document.activeElement), true);
  assert.equal(await rightAuto.isChecked(), true);
  await page.evaluate(() => showLiveTempo(null));
  await page.locator('#bpm-right').click({ button: 'right' });
  await rightMenu.getByRole('menuitem', { name: 'MANUAL' }).click();
  await tapAt('bpm-right', 15000);
  await tapAt('bpm-right', 15500);
  await rightAuto.check();
  assert.equal(await page.locator('#bpm-right').innerText(), '120\nAUTO');
  await page.evaluate(() => showLiveTempo(142));
  assert.equal(await page.locator('#bpm-right').innerText(), '142\nAUTO');

  await page.setViewportSize({ width: 320, height: 480 });
  for (const [checkbox, side] of [[leftAuto, 'right'], [rightAuto, 'left']]) {
    const geometry = await checkbox.evaluate((input) => {
      const label = input.parentElement.getBoundingClientRect();
      const control = input.closest('.pf-bpm-control').getBoundingClientRect();
      const button = input.closest('.pf-bpm-control').querySelector('[data-bpm]').getBoundingClientRect();
      return { labelLeft: label.left, labelRight: label.right, controlLeft: control.left,
        controlRight: control.right, labelTop: label.top, labelBottom: label.bottom,
        buttonLeft: button.left, buttonRight: button.right, buttonTop: button.top, buttonBottom: button.bottom };
    });
    assert.ok(geometry.labelLeft >= geometry.controlLeft && geometry.labelRight <= geometry.controlRight);
    if (side === 'right') assert.ok(geometry.labelLeft >= geometry.buttonRight);
    else assert.ok(geometry.labelRight <= geometry.buttonLeft);
    assert.ok(geometry.labelTop < geometry.buttonBottom && geometry.labelBottom > geometry.buttonTop);
    await checkbox.uncheck();
    assert.equal(await checkbox.isChecked(), false);
  }
  const [leftBox, rightBox] = await Promise.all([leftAuto.boundingBox(), rightAuto.boundingBox()]);
  assert.ok(rightBox.x - (leftBox.x + leftBox.width) <= 8);
  await page.reload();
  assert.equal(await page.locator('#bpm-left-auto').isChecked(), false);
  assert.equal(await page.locator('#bpm-right-auto').isChecked(), false);
});

test('live spectrum uses the shared renderer and stops sampling while paused', { timeout: 15000 }, async (t) => {
  const origin = await serve(t, async (req, res) => {
    if (req.url === '/ErAudio.json') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    const asset = assets.get(req.url);
    if (!asset) return res.writeHead(404).end();
    const [file, type] = asset;
    res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    let handle;
    const audio = {
      readyState: 'live', stop() {},
      addEventListener(event, callback) { if (event === 'ended') window.stopSharedAudio = callback; },
    };
    const video = { stop() {}, getCaptureHandle: () => ({ handle }) };
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        setCaptureHandleConfig(config) { handle = config.handle; },
        async getDisplayMedia() {
          return {
            getVideoTracks: () => [video], getAudioTracks: () => [audio], getTracks: () => [video, audio],
          };
        },
      },
    });
    window.MediaStream = class {};
    window.spectrumReads = 0;
    window.spectrumValue = -55;
    window.AudioContext = class {
      sampleRate = 44100;
      state = 'running';
      createAnalyser() {
        return {
          fftSize: 0,
          get frequencyBinCount() { return this.fftSize / 2; },
          getFloatFrequencyData(bins) { window.spectrumReads++; bins.fill(window.spectrumValue); },
        };
      }
      createMediaStreamSource() { return { connect() {} }; }
      async resume() {}
      async close() { this.state = 'closed'; }
    };
  });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    return route.abort();
  });
  await page.goto(origin);
  await page.evaluate(async () => {
    await localHistoryReady;
    await localHistory.importData({
      type: 'eraudio-listening-history', version: 1, exportedAt: new Date().toISOString(),
      videos: [{ videoId: 'aaaaaaaaaaa', title: 'Techno DJ mix', duration: 1800,
        chapters: [], timestamps: [], plays: 1, lastPlayed: 100 }],
      spans: [{ videoId: 'aaaaaaaaaaa', start: 0, end: 1800, playedAt: 100 }],
    });
  });
  await page.evaluate(() => {
    window.spectrumFrames = [];
    const draw = ErAudioSpectrum.prototype.draw;
    ErAudioSpectrum.prototype.draw = function (...args) {
      window.lastShowPeaks = args[5];
      window.lastDynamicColors = args[6];
      const result = draw.apply(this, args);
      window.spectrumFrames.push({
        top: this.bandTops[0] / this.canvas.height,
        level: this.bandLevels[0],
        peak: this.heldPeaks[0],
        startupProfile: this.startupProfile,
        startupPeaks: Array.from(this.startupPeaks || []),
      });
      return result;
    };
  });
  const share = page.getByRole('button', { name: 'SHARE TAB AUDIO FOR VISUALIZER' });
  assert.match(await page.locator('#live-level-status').textContent(), /Enable the visualizer and BPM/);
  await share.click();
  await page.waitForFunction(() => window.spectrumReads > 2);
  const firstAudibleFrame = await page.evaluate(() => window.spectrumFrames[0]);
  assert.ok(firstAudibleFrame.startupProfile.bass > firstAudibleFrame.startupProfile.mid);
  assert.ok(firstAudibleFrame.startupProfile.treble > firstAudibleFrame.startupProfile.mid);
  assert.ok(firstAudibleFrame.top > 0 && firstAudibleFrame.level > 0,
    'already-audible audio takes precedence over the startup sweep');
  await page.evaluate(() => { playerIsPlaying = true; });
  await page.waitForFunction(() => liveTempo.previous !== null);
  assert.ok(await page.evaluate(() => Math.abs(performance.now() - liveTempo.previous.now) < 250),
    'audio samples must use the same clock as manual taps');
  await page.evaluate(() => { playerIsPlaying = false; updateBeatLight(); });
  assert.equal(await page.locator('#live-level-setup').isHidden(), true);
  assert.equal(await page.locator('#live-spectrum').evaluate((canvas) =>
    canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
      .data.some((value, index) => index % 4 === 3 && value > 0)), true);
  const openSpectrumSettings = async () => {
    const canvas = await page.locator('#live-spectrum').boundingBox();
    await page.mouse.click(canvas.x + 5, canvas.y + canvas.height - 5, { button: 'right' });
  };
  await openSpectrumSettings();
  const peaks = page.getByRole('checkbox', { name: 'DECAYING PEAKS' });
  const colors = page.getByRole('checkbox', { name: 'DYNAMIC COLORS' });
  assert.equal(await peaks.isChecked(), true);
  assert.equal(await colors.isChecked(), true);
  await colors.uncheck();
  await page.waitForFunction(() => window.lastDynamicColors === false);
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:spectrum-colors')), 'false');
  await colors.press('Escape');
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:spectrum-colors')), 'true');
  await page.waitForFunction(() => window.lastDynamicColors === true);
  await openSpectrumSettings();
  await peaks.uncheck();
  await page.waitForFunction(() => window.lastShowPeaks === false);
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:spectrum-peaks')), 'false');
  await peaks.press('Escape');
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:spectrum-peaks')), 'true');
  await page.waitForFunction(() => window.lastShowPeaks === true);
  await openSpectrumSettings();
  await peaks.uncheck();
  await colors.uncheck();
  await page.locator('#spectrum-settings').click({ button: 'right', position: { x: 5, y: 5 } });
  const readsAtPause = await page.evaluate(() => { liveLevelsPaused = true; return window.spectrumReads; });
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => window.spectrumReads), readsAtPause);
  await page.evaluate(() => { liveLevelsPaused = false; });
  await page.waitForFunction((previous) => window.spectrumReads > previous, readsAtPause);
  await page.evaluate(() => window.stopSharedAudio());
  assert.equal(await share.isVisible(), true);
  assert.match(await page.locator('#live-level-status').textContent(), /restore the visualizer and BPM/);
  assert.equal(await page.locator('#live-level-status').isVisible(), true);
  assert.equal(await page.locator('#live-level-help').getAttribute('aria-expanded'), 'true');

  await page.evaluate(() => {
    window.spectrumValue = -Infinity;
    window.spectrumFrames = [];
    liveLevelsPaused = true;
  });
  await share.click();
  await page.waitForFunction(() => window.spectrumFrames.some((frame) => frame.startupPeaks.some((peak) => peak > 0)));
  const idleFrame = await page.evaluate(() => window.spectrumFrames[0]);
  assert.ok(idleFrame.startupPeaks.some((peak) => peak > 0), 'silent sharing starts with randomized peaks');
  assert.equal(idleFrame.level, 0, 'synthetic levels do not reach the audio-reactive display');
  await page.evaluate(() => { window.spectrumFrames = []; });
  await page.evaluate(() => window.stopSharedAudio());
  await share.click();
  await page.waitForFunction(() => window.spectrumFrames.some((frame) => frame.startupPeaks.length > 0));
  const danceFrame = await page.evaluate(() => window.spectrumFrames[0]);
  assert.ok(danceFrame.startupProfile.bass > danceFrame.startupProfile.mid, JSON.stringify(danceFrame.startupProfile));
  assert.ok(danceFrame.startupProfile.treble > danceFrame.startupProfile.mid);
  const third = danceFrame.startupPeaks.length / 3;
  assert.ok(danceFrame.startupPeaks.slice(0, third).some((peak) => peak > 0));
  assert.ok(danceFrame.startupPeaks.slice(third * 2).some((peak) => peak > 0));
  await page.evaluate(() => {
    window.spectrumFrames = [];
    playerIsPlaying = true;
    liveLevelsPaused = false;
  });
  await page.waitForFunction(() => window.spectrumFrames.length > 0);
  assert.equal(await page.evaluate(() => window.spectrumFrames[0].top), 1,
    'starting playback cancels the sweep even before audio arrives');
  await page.evaluate(() => window.stopSharedAudio());

  await page.evaluate(() => {
    playerIsPlaying = false;
    window.spectrumFrames = [];
  });
  await share.click();
  await page.waitForFunction(() => window.spectrumFrames.some((frame) => frame.startupPeaks.length > 0));
  assert.ok(await page.evaluate(() => window.spectrumFrames[0].startupPeaks.some((peak) => peak > 0)),
    'restarting sharing starts a fresh randomized confirmation');
  await page.evaluate(() => {
    window.spectrumFrames = [];
    window.spectrumValue = -55;
  });
  await page.waitForFunction(() => window.spectrumFrames.length > 0);
  const liveFrame = await page.evaluate(() => window.spectrumFrames[0]);
  assert.ok(liveFrame.top > 0 && liveFrame.top < 1 && liveFrame.level > 0 && liveFrame.peak < 1,
    'audio immediately replaces both the synthetic fill and peaks');
  await page.evaluate(() => window.stopSharedAudio());

  await page.evaluate(() => {
    playerIsPlaying = true;
    window.spectrumValue = -Infinity;
    window.spectrumFrames = [];
  });
  await share.click();
  assert.equal(await page.evaluate(() => window.spectrumFrames[0].top), 1,
    'sharing during playback skips the sweep even before audio arrives');
  await page.evaluate(() => window.stopSharedAudio());
  assert.deepEqual(errors, []);
  await page.reload();
  await openSpectrumSettings();
  assert.equal(await peaks.isChecked(), false);
  assert.equal(await colors.isChecked(), false);
  await peaks.check();
  await colors.check();
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:spectrum-peaks')), 'true');
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:spectrum-colors')), 'true');
});

const ids = { a: 'aaaaaaaaaaa', b: 'bbbbbbbbbbb', z: 'zzzzzzzzzzz' };

function fixture(entries) {
  return {
    type: 'eraudio-listening-history', version: 1,
    videos: entries.map(([name, playedAt]) => ({
      videoId: ids[name], title: `Video ${name.toUpperCase()}`, duration: 30,
      chapters: [{ start: 0, title: 'Opening' }, { start: 10, title: 'Next' }],
      timestamps: [], plays: 1, lastPlayed: playedAt,
    })),
    spans: entries.map(([name, playedAt, start = 0]) => ({ videoId: ids[name], start, end: start + 10, playedAt })),
  };
}

async function openHistory(t, data) {
  const origin = await serve(t, async (req, res) => {
    if (req.url === '/ErAudio.json') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    const asset = assets.get(req.url);
    if (!asset) return res.writeHead(404).end();
    const [file, type] = asset;
    res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(origin);
  await page.evaluate(async (data) => {
    await localHistoryReady;
    await localHistory.importData(data);
  }, data);
  await page.locator('#btn-hist').click();
  await page.locator('#history-list [data-history-location]').first().waitFor();
  return page;
}

test('local-file history shows its format and does not send its identifier to YouTube', async (t) => {
  const fileId = `file_${'A'.repeat(43)}`;
  const data = {
    type: 'eraudio-listening-history', version: 2,
    videos: [{ videoId: fileId, title: 'Test tone.mp3', source: 'mp3', duration: 12,
      chapters: [], timestamps: [], plays: 1, lastPlayed: Date.now() }],
    spans: [{ videoId: fileId, start: 0, end: 10, playedAt: Date.now() }],
  };
  const page = await openHistory(t, data);
  const entry = page.locator('#history-list [data-history-location]').first();
  assert.match(await entry.innerText(), /Test tone\.mp3/);
  assert.match(await entry.getAttribute('aria-label'), /Local MP3 file/);
  assert.match(await entry.locator('.history-title').evaluate((element) => getComputedStyle(element, '::before').content), /MP3/);
  await entry.click({ button: 'right' });
  assert.equal(await page.locator('#copy-menu [data-copy="link"]').isHidden(), true);
  assert.equal(await page.locator('#copy-menu [data-copy="youtube"]').isHidden(), true);
  await page.keyboard.press('Escape');
  await page.evaluate(() => addTrack('aaaaaaaaaaa'));
  await page.locator('#btn-vid').click();
  await page.locator('#playlist-list [data-video-id="aaaaaaaaaaa"]').click({ button: 'right' });
  assert.equal(await page.locator('#copy-menu [data-copy="link"]').isVisible(), true);
  assert.equal(await page.locator('#copy-menu [data-copy="youtube"]').isVisible(), true);
  await page.keyboard.press('Escape');
  const chooser = page.waitForEvent('filechooser');
  await entry.click();
  await chooser;
  assert.match(await page.locator('#local-audio-status').innerText(), /select Test tone\.mp3 again/i);
});

for (const [name, engine] of [['Chromium', chromium], ['Firefox', firefox]]) {
test(`local MP3 and WAV playback, history, and queue survive file reselection (${name})`, async (t) => {
  const origin = await serve(t, async (req, res) => {
    if (req.url === '/ErAudio.json') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    const asset = assets.get(req.url);
    if (!asset) return res.writeHead(404).end();
    const [file, type] = asset;
    res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
  });
  const browser = await engine.launch(name === 'Chromium' ? { args: ['--autoplay-policy=no-user-gesture-required'] } : {});
  t.after(() => browser.close());
  const page = await browser.newPage();
  if (name === 'Chromium') {
    await page.addInitScript(() => {
      window.ErAudioDesktop = { requiresVisiblePlayer: true, playbackState() {}, playbackError() {} };
    });
  }
  await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const mp3 = await readFile(new URL('./fixtures/tone.mp3', import.meta.url));
  const sampleRate = 8000;
  const samples = sampleRate * 8;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24); wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(10000 * Math.sin(2 * Math.PI * 440 * i / sampleRate)), 44 + i * 2);
  await page.goto(origin);
  await page.locator('[data-action="open"]').click();
  assert.equal(await page.locator('#open-local-files').isVisible(), true);
  await page.locator('#open-dialog [data-action="open-local-files"]').click();
  await page.locator('#local-audio-files').setInputFiles({
    name: 'tone.mp3',
    mimeType: 'audio/mpeg',
    buffer: mp3,
  });
  await page.waitForFunction(() => !localAudio.paused && localAudio.currentTime > 0.1);
  assert.equal(await page.locator('#track-title').getAttribute('data-source'), 'mp3');
  await page.locator('#youtube-settings').click();
  assert.equal(await page.evaluate(() => localAudio.paused), false);
  await page.locator('#credentials-cancel').click();
  await page.locator('#btn-pl').click();
  await page.locator('#show-local-audio').click();
  await page.locator('#local-audio-files').setInputFiles([
    { name: 'tone.mp3', mimeType: 'audio/mpeg', buffer: mp3 },
    { name: 'tone.wav', mimeType: 'audio/wav', buffer: wav },
  ]);
  await page.waitForFunction(() => document.querySelectorAll('#local-audio-list [data-local-audio-id]').length === 2);
  assert.equal(await page.locator('#local-audio-list [data-source="mp3"]').count(), 1);
  assert.equal(await page.locator('#local-audio-list [data-source="wav"]').count(), 1);
  await page.locator('#local-audio-list [data-source="mp3"]').click();
  await page.waitForFunction(() => !localAudio.paused && localAudio.currentTime > 0.1);
  assert.equal(await page.locator('#track-title').getAttribute('data-source'), 'mp3');
  assert.match(await page.locator('#track-title').evaluate((element) => getComputedStyle(element, '::before').content), /MP3/);
  const placeholder = page.locator('#local-video-placeholder');
  assert.equal(await page.getByRole('img', { name: 'Local MP3 file' }).isVisible(), true);
  assert.deepEqual(await page.evaluate(() => {
    const icon = getComputedStyle(localVideoPlaceholder, '::before');
    const badge = getComputedStyle(trackTitleDisplay, '::before');
    return [icon.content === badge.content, parseFloat(icon.fontSize) > parseFloat(badge.fontSize),
      getComputedStyle(document.querySelector('#yt-player')).visibility];
  }), [true, true, 'hidden']);
  assert.deepEqual(await page.evaluate(() => [videoMode, isLocalAudio(), videoWindow.hidden]), ['pane', true, false]);
  await page.locator('#btn-video').click();
  assert.deepEqual(await page.evaluate(() => [videoMode, isLocalAudio(), videoWindow.hidden]), ['closed', true, true]);
  assert.equal(await page.locator('#video-window').evaluate((element) => getComputedStyle(element).opacity), '0');
  assert.equal(await page.locator('#btn-video').getAttribute('aria-pressed'), 'false');
  assert.equal(await page.evaluate(() => localAudio.paused), false);
  await page.locator('#btn-video').click();
  assert.equal(await page.locator('#video-window').isVisible(), true);
  assert.equal(await page.locator('#btn-video').getAttribute('aria-pressed'), 'true');
  await page.evaluate(() => setVideoMode('large'));
  assert.equal(await page.locator('#video-close').getAttribute('aria-label'), 'Close video player');
  await page.locator('#video-close').click();
  assert.equal(await page.evaluate(() => localAudio.paused), false);
  if (name === 'Chromium') {
    await page.evaluate(() => window.dispatchEvent(new Event('eraudio-window-minimized')));
    assert.equal(await page.evaluate(() => localAudio.paused), false);
  }
  const identities = await page.evaluate(async () => {
    const bytes = new Uint8Array(4 * 1024 * 1024 + 19);
    bytes.set([82, 73, 70, 70], 0);
    bytes.set([87, 65, 86, 69], 8);
    const first = await ErAudioLocalAudio.identify(new File([bytes], 'first.wav'));
    const renamed = await ErAudioLocalAudio.identify(new File([bytes], 'renamed.wav'));
    bytes[bytes.length - 1] = 1;
    const changed = await ErAudioLocalAudio.identify(new File([bytes], 'changed.wav'));
    return [first.videoId, renamed.videoId, changed.videoId];
  });
  assert.equal(identities[0], identities[1]);
  assert.notEqual(identities[0], identities[2]);
  await page.waitForFunction(() => localAudio.currentTime >= 5.6, null, { timeout: 10000 });
  await page.locator('.transport-btn[data-action="play"]').click();
  await page.waitForFunction(() => localAudio.paused);
  await page.waitForFunction(async () => (await listeningHistory.getAll()).videos.length > 0);
  const history = await page.evaluate(async () => { await listeningHistory.queue; return listeningHistory.getAll(); });
  assert.equal(history.videos[0].source, 'mp3');
  assert.ok(history.spans[0].end >= 5);
  await page.getByRole('button', { name: 'TOP', exact: true }).click();
  const pausedLocalRow = page.locator(`#history-list [data-video-id="${history.videos[0].videoId}"]`);
  await pausedLocalRow.waitFor();
  assert.equal(await pausedLocalRow.getAttribute('aria-current'), 'time');
  await page.getByRole('radio', { name: 'VIDEOS', exact: true }).click();
  await page.locator(`#history-list [data-video-id="${history.videos[0].videoId}"][aria-current="true"]`).waitFor();
  assert.equal(await pausedLocalRow.getAttribute('aria-current'), 'true');
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await page.waitForTimeout(500);
  assert.equal(await pausedLocalRow.getAttribute('aria-current'), null);
  await page.getByRole('button', { name: 'Collapse listening history panel' }).click();
  await page.locator('.transport-btn[data-action="next"]').click();
  await page.waitForFunction(() => !localAudio.paused && playingTrack.source === 'wav');
  assert.equal(await page.locator('#track-title').getAttribute('data-source'), 'wav');
  await page.locator('#btn-video').click();
  assert.equal(await page.getByRole('img', { name: 'Local WAV file' }).isVisible(), true);
  assert.equal(await placeholder.evaluate((element) => getComputedStyle(element, '::before').content),
    await page.locator('#track-title').evaluate((element) => getComputedStyle(element, '::before').content));
  assert.equal(await page.evaluate(() => localAudio.paused), false);
  await page.locator('#btn-video').click();
  await page.evaluate(() => updateControl('speed', 1.25));
  assert.equal(await page.evaluate(() => localAudio.playbackRate), 1.25);
  await page.locator('.transport-btn[data-action="play"]').click();
  await page.reload();
  await page.locator('#btn-pl').click();
  await page.locator('#show-local-audio').click();
  assert.match(await page.locator('#local-audio-list [data-source="mp3"]').innerText(), /select file again/i);
  let chooserPromise = page.waitForEvent('filechooser');
  await page.locator('#local-audio-list [data-source="mp3"]').click();
  let chooser = await chooserPromise;
  await chooser.setFiles({ name: 'wrong.wav', mimeType: 'audio/wav', buffer: wav });
  await page.waitForFunction(() => document.querySelector('#local-audio-status').textContent.includes('does not match'));
  chooserPromise = page.waitForEvent('filechooser');
  await page.locator('#local-audio-list [data-source="mp3"]').click();
  chooser = await chooserPromise;
  await chooser.setFiles({ name: 'renamed.mp3', mimeType: 'audio/mpeg', buffer: mp3 });
  await page.waitForFunction(() => !localAudio.paused && playingTrack?.source === 'mp3');
  assert.equal(await page.locator('#local-audio-list [data-local-audio-id]').count(), 2);
  chooserPromise = page.waitForEvent('filechooser');
  await page.locator('#local-audio-list [data-source="wav"]').click();
  chooser = await chooserPromise;
  await chooser.setFiles({ name: 'tone.wav', mimeType: 'audio/wav', buffer: wav });
  await page.waitForFunction(() => !localAudio.paused && playingTrack?.source === 'wav');
  await page.locator('#local-audio-list [data-source="mp3"]').click();
  await page.waitForFunction(() => !localAudio.paused && playingTrack?.source === 'mp3');
  await page.evaluate(() => {
    window.originalLocalTestPlayer = document.querySelector('#yt-player');
    window.YT = { PlayerState: { PLAYING: 1, PAUSED: 2, BUFFERING: 3, ENDED: 0, CUED: 5 } };
    window.sourceSwitch = { state: 2, loads: [], stops: 0, id: '' };
    ytReady = true;
    ytPlayer = {
      getPlayerState: () => window.sourceSwitch.state,
      getVideoData: () => ({ video_id: window.sourceSwitch.id }),
      getDuration: () => 10,
      getCurrentTime: () => 0,
      getPlaybackRate: () => 1,
      getAvailablePlaybackRates: () => [0.5, 1, 1.5],
      loadVideoById(id) { window.sourceSwitch.id = id; window.sourceSwitch.loads.push(id); window.sourceSwitch.state = 1; },
      cueVideoById() {},
      stopVideo() { window.sourceSwitch.stops++; window.sourceSwitch.state = 2; },
      pauseVideo() { window.sourceSwitch.state = 2; },
      setVolume() {}, setPlaybackRate() {},
    };
    addTrack('abcdefghijk');
  });
  await page.locator('#btn-vid').click();
  await page.locator('#playlist-list [data-video-id="abcdefghijk"]').click();
  assert.equal(await page.evaluate(() => localAudio.paused), true);
  assert.deepEqual(await page.evaluate(() => window.sourceSwitch.loads), ['abcdefghijk']);
  assert.equal(await page.locator('#video-window').isVisible(), true);
  assert.equal(await page.evaluate(() => playerVisible()), true);
  assert.equal(await placeholder.isHidden(), true);
  assert.deepEqual(await page.evaluate(() => [
    document.querySelector('#yt-player') === window.originalLocalTestPlayer,
    getComputedStyle(document.querySelector('#yt-player')).visibility,
  ]), [true, 'visible']);
  assert.equal(await page.locator('#track-title').getAttribute('data-source'), 'youtube');
  await page.locator('#local-audio-list [data-source="mp3"]').click();
  await page.waitForFunction(() => !localAudio.paused && playingTrack?.source === 'mp3');
  assert.equal(await page.evaluate(() => window.sourceSwitch.stops), 1);
  await page.evaluate(() => {
    window.sourceSwitch.state = YT.PlayerState.PLAYING;
    onPlayerStateChange({ data: YT.PlayerState.PLAYING });
  });
  assert.equal(await page.evaluate(() => window.sourceSwitch.state), 2);
  assert.equal(await page.evaluate(() => localAudio.paused), false);
  await page.locator('#local-audio-files').setInputFiles({
    name: 'broken.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('not an audio file'),
  });
  await page.waitForFunction(() => document.querySelector('#local-audio-status').textContent.includes('not a supported'));
  assert.equal(await page.locator('#local-audio-list [data-local-audio-id]').count(), 2);
  await page.evaluate(() => { localAudio.currentTime = localAudio.duration - 0.2; });
  await page.waitForFunction(() => playingTrack?.source === 'wav' && !localAudio.paused);
});
}

test('playback start offers an optional refresh when a newer build is published', { timeout: 20000 }, async (t) => {
  const currentBuild = 'a'.repeat(40);
  let publishedBuild = currentBuild;
  let versionChecks = 0;
  const origin = await serve(t, async (req, res) => {
    if (req.url.startsWith('/version.json?')) {
      versionChecks += 1;
      return res.writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ buildId: publishedBuild }));
    }
    if (req.url === '/ErAudio.json') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    const asset = assets.get(req.url);
    if (!asset) return res.writeHead(404).end();
    const [file, type] = asset;
    let content = await readFile(new URL(`../${file}`, import.meta.url));
    if (req.url === '/') {
      content = content.toString().replace('<meta name="eraudio-build" content="">',
        `<meta name="eraudio-build" content="${currentBuild}">`);
    }
    res.writeHead(200, { 'Content-Type': type }).end(content);
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(origin);
  await page.locator('#btn-hist').click();
  assert.equal(await page.locator('meta[name="eraudio-build"]').getAttribute('content'), currentBuild);

  const update = page.locator('#app-update');
  const mainUpdate = page.locator('#app-update-main');
  assert.equal(await update.isHidden(), true);
  assert.equal(await mainUpdate.isHidden(), true);
  assert.equal(versionChecks, 0);
  const firstCheck = page.waitForResponse((response) => response.url().includes('/version.json?'));
  await page.evaluate(() => {
    window.YT = { PlayerState: { PLAYING: 1, PAUSED: 2 } };
    setVideoMode('large');
    onPlayerStateChange({ data: YT.PlayerState.PLAYING });
  });
  await firstCheck;
  assert.equal(await update.isHidden(), true);
  assert.equal(versionChecks, 1);
  await page.evaluate(() => onPlayerStateChange({ data: YT.PlayerState.PLAYING }));
  assert.equal(versionChecks, 1);

  publishedBuild = 'b'.repeat(40);
  await page.evaluate(() => onPlayerStateChange({ data: YT.PlayerState.PAUSED }));
  const secondCheck = page.waitForResponse((response) => response.url().includes('/version.json?'));
  await page.evaluate(() => onPlayerStateChange({ data: YT.PlayerState.PLAYING }));
  await secondCheck;
  await update.waitFor({ state: 'visible' });
  await mainUpdate.waitFor({ state: 'visible' });
  assert.equal(await update.getAttribute('aria-label'),
    'A newer ErAudio version is available. Refresh to load it.');
  assert.equal(await mainUpdate.getAttribute('aria-label'),
    'A newer ErAudio version is available. Refresh to load it.');
  assert.equal(versionChecks, 2);

  const navigation = page.waitForNavigation();
  await mainUpdate.click();
  await navigation;
  assert.equal(await update.isHidden(), true);
  assert.equal(await mainUpdate.isHidden(), true);
});

function waitForHistoryRows(page, expected) {
  return page.waitForFunction((expected) => {
    const rows = [...document.querySelectorAll('#history-list [data-history-location]')].map((button) =>
      [button.dataset.historyLocation, button.querySelector('.history-rank').textContent]);
    return JSON.stringify(rows) === JSON.stringify(expected);
  }, expected);
}

test('history management requires deliberate confirmation and offers a restorable backup', async (t) => {
  const data = fixture([['a', Date.now()]]);
  const page = await openHistory(t, data);
  const manage = page.getByRole('button', { name: 'MANAGE HISTORY' });
  const dialog = page.getByRole('dialog', { name: 'MANAGE LISTENING HISTORY' });
  const confirm = dialog.getByLabel('Type DELETE HISTORY to enable deletion');
  const remove = dialog.getByRole('button', { name: 'DELETE HISTORY', exact: true });

  await manage.click();
  assert.match(await dialog.locator('#history-manage-scope').innerText(), /this browser.*Synced account history is not deleted/);
  assert.equal(await remove.isDisabled(), true);
  await confirm.fill('delete history');
  assert.equal(await remove.isDisabled(), true);
  const downloadPromise = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'EXPORT BACKUP' }).click();
  const download = await downloadPromise;
  assert.deepEqual(JSON.parse(await readFile(await download.path(), 'utf8')).spans, data.spans);
  await confirm.fill('DELETE HISTORY');
  assert.equal(await remove.isEnabled(), true);
  await dialog.getByRole('button', { name: 'CANCEL' }).click();
  assert.equal((await page.evaluate(() => localHistory.getAll())).spans.length, 1);

  await manage.click();
  assert.equal(await confirm.inputValue(), '');
  await confirm.fill('DELETE HISTORY');
  await page.evaluate(() => { historySync = { token: 'new-account', email: 'other@example.test' }; });
  await remove.click();
  assert.match(await dialog.locator('#history-manage-status').innerText(), /History changed/);
  assert.equal((await page.evaluate(() => localHistory.getAll())).spans.length, 1);
  await page.evaluate(() => { historySync = null; });
  await dialog.getByRole('button', { name: 'CANCEL' }).click();

  await page.evaluate(() => {
    window.originalHistoryClear = localHistory.clear;
    localHistory.clear = async () => { throw new Error('Simulated storage failure'); };
  });
  await manage.click();
  await confirm.fill('DELETE HISTORY');
  await remove.click();
  await dialog.getByText('Deletion could not be completed.', { exact: false }).waitFor();
  assert.equal(await dialog.isVisible(), true);
  assert.equal(await remove.isDisabled(), true);
  assert.equal((await page.evaluate(() => localHistory.getAll())).spans.length, 1);
  await dialog.getByRole('button', { name: 'CANCEL' }).click();
  await page.evaluate(() => { localHistory.clear = window.originalHistoryClear; });

  await manage.click();
  await confirm.fill('DELETE HISTORY');
  await remove.click();
  await page.waitForFunction(async () => (await localHistory.getAll()).spans.length === 0);
  await page.evaluate((snapshot) => localHistory.importData(snapshot), data);
  assert.equal((await page.evaluate(() => localHistory.getAll())).spans.length, 1);
});

test('TOP sorts every column in both directions without changing popularity ranks', async (t) => {
  const data = fixture([['a', Date.now()], ['b', Date.now()], ['z', Date.now()]]);
  for (const [index, title, duration, plays, seconds] of [
    [0, 'Beta Short Mix', 600, 8, 10], [1, 'Alpha Long Set', 7200, 3, 40], [2, 'Gamma Unknown', 0, 10, 20],
  ]) {
    Object.assign(data.videos[index], { title, duration, plays, chapters: [] });
    data.spans[index].end = seconds;
  }
  const page = await openHistory(t, data);
  const titleHeader = page.locator('[data-history-sort="title"]');
  assert.equal(await titleHeader.innerText(), 'TRACK / SEGMENT');
  await page.getByRole('radio', { name: 'VIDEOS', exact: true }).click();
  assert.equal(await titleHeader.innerText(), 'VIDEOS');
  assert.equal(await titleHeader.getAttribute('aria-label'), 'VIDEOS');
  assert.equal(await page.getByRole('button', { name: 'TIME', exact: true }).innerText(), 'TIME');
  assert.equal(await page.getByRole('button', { name: 'DURATION', exact: true }).innerText(), 'DURATION');
  const a = [`${ids.a}:0`, '3'];
  const b = [`${ids.b}:0`, '1'];
  const z = [`${ids.z}:0`, '2'];
  await waitForHistoryRows(page, [b, z, a]);
  for (const [column, first, second] of [
    ['title', [b, a, z], [z, a, b]],
    ['listens', [z, a, b], [b, a, z]],
    ['seconds', [b, z, a], [a, z, b]],
    ['length', [b, a, z], [a, b, z]],
    ['rank', [b, z, a], [a, z, b]],
  ]) {
    const header = page.locator(`[data-history-sort="${column}"]`);
    await header.click();
    await waitForHistoryRows(page, first);
    assert.equal(await header.getAttribute('aria-pressed'), 'true');
    await header.click();
    await waitForHistoryRows(page, second);
    if (column === 'seconds') assert.equal(await header.getAttribute('aria-label'), 'TIME, sorted ascending');
  }
  assert.equal(await page.locator(`[data-history-location="${ids.b}:0"] .history-length`).innerText(), '2:00:00');
  assert.equal(await page.locator(`[data-history-location="${ids.z}:0"] .history-length`).innerText(), '--');
  await page.getByRole('searchbox', { name: 'Search listening history' }).fill('SHORT');
  await waitForHistoryRows(page, [a]);
  assert.equal(await page.locator('#history-results').innerText(), '1 OF 1 MATCHES / 3 ENTRIES');
});

test('TOP listening bars follow entries across sorting, search, and views', async (t) => {
  const data = fixture([['a', Date.now()], ['b', Date.now()], ['z', Date.now()]]);
  for (const [index, title, seconds] of [[0, 'Beta', 10], [1, 'Alpha', 40], [2, 'Gamma', 20]]) {
    Object.assign(data.videos[index], { title, duration: 60, chapters: [] });
    data.spans[index].end = seconds;
  }
  const page = await openHistory(t, data);
  const bars = () => page.locator('#history-list .history-item').evaluateAll((buttons) =>
    buttons.map((button) => {
      const bar = getComputedStyle(button, '::before');
      return {
        id: button.dataset.videoId,
        percent: parseFloat(button.style.getPropertyValue('--history-bar-width')),
        rendered: parseFloat(bar.width) / button.clientWidth * 100,
        color: bar.backgroundColor,
        left: parseFloat(bar.left),
      };
    }));
  const assertBars = async (expectedIds) => {
    const values = await bars();
    assert.deepEqual(values.map((value) => value.id), expectedIds);
    for (const value of values) {
      const expected = { [ids.a]: 1, [ids.b]: 100, [ids.z]: 34 }[value.id];
      assert.equal(value.percent, expected);
      assert.ok(Math.abs(value.rendered - expected) < 0.1);
      assert.equal(value.left, 0);
      assert.equal(value.color, 'rgba(36, 132, 48, 0.25)');
    }
  };
  await assertBars([ids.b, ids.z, ids.a]);
  await page.getByRole('radio', { name: 'VIDEOS', exact: true }).click();
  await waitForHistoryRows(page, [[`${ids.b}:0`, '1'], [`${ids.z}:0`, '2'], [`${ids.a}:0`, '3']]);
  await page.locator('[data-history-sort="title"]').click();
  await waitForHistoryRows(page, [[`${ids.b}:0`, '1'], [`${ids.a}:0`, '3'], [`${ids.z}:0`, '2']]);
  await assertBars([ids.b, ids.a, ids.z]);
  await page.locator('[data-history-sort="seconds"]').click();
  await waitForHistoryRows(page, [[`${ids.b}:0`, '1'], [`${ids.z}:0`, '2'], [`${ids.a}:0`, '3']]);
  await assertBars([ids.b, ids.z, ids.a]);
  const playing = page.locator(`[data-history-location="${ids.b}:0"]`);
  await playing.hover();
  await page.evaluate((id) => setPlaybackHighlight({ videoId: id, position: 0 }), ids.b);
  assert.equal(await playing.getAttribute('aria-current'), 'true');
  await assertBars([ids.b, ids.z, ids.a]);
  await page.getByRole('searchbox', { name: 'Search listening history' }).fill('Gamma');
  await waitForHistoryRows(page, [[`${ids.z}:0`, '2']]);
  await assertBars([ids.z]);
});

test('TOP gives equal listening times full bars and zero listening time no bar', async (t) => {
  const data = fixture([['a', Date.now()], ['b', Date.now()]]);
  data.videos.push({ videoId: ids.z, title: 'No time', plays: 1, lastPlayed: Date.now() });
  const page = await openHistory(t, data);
  await page.getByRole('radio', { name: 'VIDEOS', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('#history-list .history-item').length === 3);
  const widths = await page.locator('#history-list .history-item').evaluateAll((buttons) =>
    buttons.map((button) => [button.dataset.videoId, button.style.getPropertyValue('--history-bar-width')]));
  assert.deepEqual(widths, [[ids.a, '100%'], [ids.b, '100%'], [ids.z, '0%']]);
});

test('TOP groups listening metrics on hover and keyboard focus while keeping duration separate', async (t) => {
  const page = await openHistory(t, fixture([['a', Date.now()]]));
  const group = page.getByRole('group', { name: 'Your listening', exact: true });
  const listens = group.getByRole('button', { name: 'LISTENS', exact: true });
  const time = group.getByRole('button', { name: 'TIME', exact: true });
  const duration = page.getByRole('button', { name: 'DURATION', exact: true });
  const layout = await page.evaluate(() => ({
    height: document.querySelector('#history-columns').getBoundingClientRect().height,
    legendTop: document.querySelector('.history-listening-heading').getBoundingClientRect().top,
    tableTop: document.querySelector('.history-table').getBoundingClientRect().top,
    searchBottom: document.querySelector('#history-search').getBoundingClientRect().bottom,
    titleBottom: document.querySelector('[data-history-sort="title"]').getBoundingClientRect().bottom,
    timeBottom: document.querySelector('[data-history-sort="seconds"]').getBoundingClientRect().bottom,
  }));
  assert.ok(layout.height <= 34, `the grouped header should fit one compact row, got ${layout.height}px`);
  assert.ok(layout.legendTop >= layout.tableTop, 'the border legend must not be clipped by the scrolling table');
  assert.ok(layout.legendTop >= layout.searchBottom, 'the border legend must not overlap the search field');
  assert.ok(layout.legendTop - layout.searchBottom <= 4, 'the search field should sit close to the listening group');
  assert.equal(layout.titleBottom, layout.timeBottom);
  const color = (element) => element.evaluate((button) => getComputedStyle(button).color);
  const initial = await color(listens);
  const durationColor = await color(duration);
  await listens.hover();
  const highlighted = await color(listens);
  assert.notEqual(highlighted, initial);
  assert.equal(await color(time), highlighted);
  assert.equal(await color(duration), durationColor);
  await page.mouse.move(0, 0);
  await duration.focus();
  assert.equal(await color(listens), initial);
  await duration.press('Shift+Tab');
  assert.equal(await time.evaluate((button) => document.activeElement === button), true);
  assert.equal(await color(listens), highlighted);
  assert.equal(await color(time), highlighted);
  assert.equal(await color(duration), durationColor);
  await time.press('Tab');
  assert.equal(await color(listens), initial);
  await page.setViewportSize({ width: 360, height: 800 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(await page.locator('#history-window .history-table').evaluate((table) => table.scrollWidth > table.clientWidth), true);
  const positions = await page.evaluate(() => ({
    header: document.querySelector('[data-history-sort="listens"]').getBoundingClientRect().left,
    cell: document.querySelector('.history-count').getBoundingClientRect().left,
  }));
  assert.ok(Math.abs(positions.header - positions.cell) <= 1, 'grouped headings must stay aligned with their row cells');
});

test('TOP searches all entries before its display limit and keeps full-list ranks', async (t) => {
  const now = Date.now();
  const videos = Array.from({ length: 201 }, (_, index) => ({
    videoId: `video${String(index).padStart(6, '0')}`,
    title: index === 200 ? 'Deep Night Set' : `Other set ${index}`,
    duration: 7200, chapters: [], timestamps: [], plays: 1, lastPlayed: now,
  }));
  const page = await openHistory(t, {
    type: 'eraudio-listening-history', version: 1, videos,
    spans: videos.map(({ videoId }, index) => ({ videoId, start: 0, end: 201 - index, playedAt: now })),
  });
  await page.getByRole('radio', { name: 'VIDEOS', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#history-results').textContent === '200 OF 201 ENTRIES');
  const search = page.getByRole('searchbox', { name: 'Search listening history' });
  for (const query of ['  NIGHT   deep  ', 'VIDEO000200']) {
    await search.fill(query);
    await waitForHistoryRows(page, [['video000200:0', '201']]);
    assert.equal(await page.locator('#history-results').innerText(), '1 OF 1 MATCHES / 201 ENTRIES');
  }
  await search.fill('not a matching track');
  await page.getByText('No history matches your search.', { exact: true }).waitFor();
  assert.equal(await page.locator('#history-results').innerText(), '0 OF 0 MATCHES / 201 ENTRIES');
  await search.fill('');
  await page.waitForFunction(() => document.querySelectorAll('#history-list [data-history-location]').length === 200);
  await page.setViewportSize({ width: 320, height: 600 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(await page.locator('#history-window .history-table').evaluate((table) => table.scrollWidth > table.clientWidth), true);
  await page.locator('[data-history-sort="length"]').scrollIntoViewIfNeeded();
  assert.ok((await page.locator('[data-history-sort="length"]').boundingBox()).width > 0);
});

test('TOP searches segment names and uses segment length without guessing unknown endings', async (t) => {
  const data = fixture([['a', Date.now()], ['b', Date.now()]]);
  Object.assign(data.videos[0], {
    title: 'Long Set', duration: 120, chapters: [{ start: 0, title: 'Opening' }, { start: 10, title: 'Closing' }],
  });
  Object.assign(data.videos[1], {
    title: 'Unknown Set', duration: 0, chapters: [{ start: 0, title: 'Opening' }, { start: 20, title: 'Closing' }],
  });
  data.spans.push({ videoId: ids.a, start: 10, end: 40, playedAt: Date.now() },
    { videoId: ids.b, start: 20, end: 25, playedAt: Date.now() });
  const page = await openHistory(t, data);
  await page.getByRole('searchbox', { name: 'Search listening history' }).fill('closing');
  await waitForHistoryRows(page, [[`${ids.a}:10`, '1'], [`${ids.b}:20`, '4']]);
  assert.equal(await page.locator(`[data-history-location="${ids.a}:10"] .history-length`).innerText(), '01:50');
  assert.equal(await page.locator(`[data-history-location="${ids.b}:20"] .history-length`).innerText(), '--');
  const length = page.locator('[data-history-sort="length"]');
  await length.click();
  await waitForHistoryRows(page, [[`${ids.a}:10`, '1'], [`${ids.b}:20`, '4']]);
  await length.click();
  await waitForHistoryRows(page, [[`${ids.a}:10`, '1'], [`${ids.b}:20`, '4']]);
  await page.getByRole('radio', { name: 'VIDEOS', exact: true }).click();
  await page.getByText('No history matches your search.', { exact: true }).waitFor();
  await page.getByRole('searchbox', { name: 'Search listening history' }).fill('long');
  await waitForHistoryRows(page, [[`${ids.a}:0`, '1']]);
  assert.equal(await page.locator('.history-length').innerText(), '02:00');
});

test('TOP filters calendar periods and preserves dated plays in backups', { timeout: 20000 }, async (t) => {
  const origin = await serve(t, async (req, res) => {
    if (req.url === '/ErAudio.json') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    const asset = assets.get(req.url);
    if (!asset) return res.writeHead(404).end();
    const [file, type] = asset;
    res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ timezoneId: 'America/New_York' });
  await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(origin);
  const result = await page.evaluate(async () => {
    await localHistoryReady;
    const today = Date.parse('2026-03-09T10:00:00-04:00');
    const yesterday = Date.parse('2026-03-08T10:00:00-04:00');
    Date.now = () => Date.parse('2026-03-09T12:00:00-04:00');
    const data = {
      type: 'eraudio-listening-history', version: 1,
      videos: [
        { videoId: 'aaaaaaaaaaa', title: 'Recent', duration: 30, chapters: [], timestamps: [], plays: 2, lastPlayed: today },
        { videoId: 'bbbbbbbbbbb', title: 'Older', duration: 30, chapters: [], timestamps: [], plays: 1, lastPlayed: yesterday },
        { videoId: 'zzzzzzzzzzz', title: 'Legacy', duration: 30, chapters: [], timestamps: [], plays: 5, lastPlayed: today },
      ],
      spans: [
        { videoId: 'aaaaaaaaaaa', start: 0, end: 10, playedAt: today, playedUntil: today + 10000,
          sessionId: '00000000-0000-0000-0000-000000000001', sessionStartedAt: today },
        { videoId: 'aaaaaaaaaaa', start: 0, end: 10, playedAt: yesterday },
        { videoId: 'bbbbbbbbbbb', start: 0, end: 10, playedAt: yesterday },
        { videoId: 'zzzzzzzzzzz', start: 0, end: 10, playedAt: today },
      ],
    };
    const legacy = structuredClone(data);
    delete legacy.spans[0].sessionId;
    delete legacy.spans[0].sessionStartedAt;
    delete legacy.spans[0].playedUntil;
    const first = await localHistory.importData(legacy);
    const second = await localHistory.importData(data);
    await localHistory.importData(legacy);
    const exported = await localHistory.exportData();
    return { first, second, exported };
  });
  assert.equal(result.first.spans, 4);
  assert.equal(result.second.spans, 0);
  assert.equal(result.exported.spans[0].sessionId, '00000000-0000-0000-0000-000000000001');
  await page.getByRole('button', { name: 'TOP', exact: true }).click();
  const period = page.getByLabel('TIME PERIOD');
  assert.equal(await period.inputValue(), 'all');
  await period.selectOption('today');
  await page.getByRole('radio', { name: 'VIDEOS', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('#history-list button').length === 2);
  assert.equal(await page.locator('#history-list [data-history-location="aaaaaaaaaaa:0"] .history-count').innerText(), '1');
  assert.equal(await page.locator('#history-list [data-history-location="aaaaaaaaaaa:0"] .history-time').innerText(), '00:10');
  assert.equal(await page.locator('#history-list [data-history-location="zzzzzzzzzzz:0"] .history-count').innerText(), '≥0');
  assert.equal(await page.locator('#history-list [data-history-location="bbbbbbbbbbb:0"]').count(), 0);
  assert.equal(await page.locator('#history-period-note').evaluate((note) => note.hidden), false);
  await page.getByRole('searchbox', { name: 'Search listening history' }).fill('Older');
  await page.getByText('No history matches your search.', { exact: true }).waitFor();
  await period.selectOption('week');
  await waitForHistoryRows(page, [[`${ids.b}:0`, '2']]);
  await page.getByRole('searchbox', { name: 'Search listening history' }).fill('');
  await page.waitForFunction(() => document.querySelectorAll('#history-list button').length === 3);
  await period.selectOption('all');
  await page.waitForFunction(() => document.querySelector('#history-list [data-history-location="zzzzzzzzzzz:0"] .history-count')?.textContent === '5');
  assert.equal(await page.locator('#history-period-note').evaluate((note) => note.hidden), true);
  await page.getByRole('button', { name: 'MANAGE HISTORY' }).click();
  const dialog = page.getByRole('dialog', { name: 'MANAGE LISTENING HISTORY' });
  await dialog.getByLabel('Type DELETE HISTORY to enable deletion').fill('DELETE HISTORY');
  const clear = dialog.getByRole('button', { name: 'DELETE HISTORY', exact: true });
  await clear.hover();
  const [red, green, blue] = await clear.evaluate((button) =>
    getComputedStyle(button).backgroundColor.match(/\d+/g).map(Number));
  assert.ok(green > 128 && blue > 128 && red > Math.max(green, blue), 'DELETE HISTORY should have a light-red hover background');
});

test('HIST keeps chronological sessions across reloads, searches all plays and replays their starting positions', { timeout: 25000 }, async (t) => {
  const origin = await serve(t, async (req, res) => {
    if (req.url === '/ErAudio.json') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    const asset = assets.get(req.url);
    if (!asset) return res.writeHead(404).end();
    const [file, type] = asset;
    res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(origin);
  await page.evaluate(async () => {
    await localHistoryReady;
    const id = (number) => `00000000-0000-0000-0000-${String(number).padStart(12, '0')}`;
    await localHistory.importData({
      type: 'eraudio-listening-history', version: 1,
      videos: [
        { videoId: 'aaaaaaaaaaa', title: 'Repeat track' },
        { videoId: 'bbbbbbbbbbb', title: 'Other track' },
        { videoId: 'ccccccccccc', title: 'Old search result' },
      ],
      spans: [
        { videoId: 'aaaaaaaaaaa', start: 80, end: 100, playedAt: 2000, sessionId: id(2), sessionStartedAt: 2000 },
        { videoId: 'aaaaaaaaaaa', start: 10, end: 20, playedAt: 1100, sessionId: id(1), sessionStartedAt: 1000 },
        { videoId: 'aaaaaaaaaaa', start: 60, end: 70, playedAt: 1000, sessionId: id(1), sessionStartedAt: 1000 },
        { videoId: 'bbbbbbbbbbb', start: 0, end: 10, playedAt: 1500, sessionId: id(3), sessionStartedAt: 1500 },
        ...Array.from({ length: 201 }, (_, index) => ({
          videoId: 'ccccccccccc', start: 0, end: 10, playedAt: 100 + index,
        })),
      ],
    });
  });
  const toggle = page.getByRole('button', { name: 'HIST', exact: true });
  await toggle.click();
  await page.waitForFunction(() => document.querySelectorAll('#recent-list .recent-item').length === 200);
  const rows = page.locator('#recent-list .recent-item');
  assert.deepEqual(await rows.evaluateAll((buttons) => buttons.slice(0, 3).map((button) =>
    [button.dataset.videoId, button.dataset.recentStart])),
  [['aaaaaaaaaaa', '80'], ['bbbbbbbbbbb', '0'], ['aaaaaaaaaaa', '60']]);
  const alignment = await page.evaluate(() => ({
    headings: [...document.querySelector('.recent-columns').children].map((cell) => cell.getBoundingClientRect().left),
    cells: [...document.querySelector('.recent-item').children].map((cell) => cell.getBoundingClientRect().left),
  }));
  assert.ok(alignment.headings.every((left, index) => Math.abs(left - alignment.cells[index]) <= 1));
  assert.match(await page.locator('#recent-results').innerText(), /200 OF 204 PLAYS/);
  assert.match(await page.locator('#recent-sync-status').innerText(), /Sign in with Google/);
  await page.locator('#recent-more').click();
  await page.waitForFunction(() => document.querySelectorAll('#recent-list .recent-item').length === 204);
  assert.equal(await page.locator('#recent-more').isHidden(), true);
  await page.getByRole('searchbox', { name: 'Search recently played' }).fill('Repeat');
  await page.waitForFunction(() => document.querySelectorAll('#recent-list .recent-item').length === 2);
  await rows.first().click();
  assert.match(await page.locator('#recent-message').innerText(), /not ready/);
  await page.reload();
  await toggle.click();
  await page.waitForFunction(() => document.querySelectorAll('#recent-list .recent-item').length === 200);
  await page.getByRole('searchbox', { name: 'Search recently played' }).fill('Old search');
  await page.waitForFunction(() => document.querySelectorAll('#recent-list .recent-item').length === 200
    && document.querySelector('#recent-results').textContent.includes('201 PLAYS MATCHING'));
  await page.getByRole('searchbox', { name: 'Search recently played' }).fill('Repeat');
  await page.waitForFunction(() => document.querySelectorAll('#recent-list .recent-item').length === 2);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text) => { window.lastCopied = text; } }, configurable: true,
    });
    window.YT = { PlayerState: { PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5, ENDED: 0 } };
    ytReady = true;
    ytPlayer = {
      getVideoData() { return { video_id: this.videoId }; },
      getCurrentTime() { return this.position; },
      getDuration() { return 200; },
      getPlayerState() { return 1; },
      getPlaybackRate() { return 1; },
      loadVideoById({ videoId, startSeconds }) { this.videoId = videoId; this.position = startSeconds; },
    };
  });
  await rows.nth(1).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'COPY ERAUDIO LINK', exact: true }).click();
  assert.equal(await page.evaluate(() => window.lastCopied), 'https://eraudio.ericangleton.com/aaaaaaaaaaa?t=60s&autoplay=1');
  await rows.nth(1).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'COPY YOUTUBE LINK', exact: true }).click();
  assert.equal(await page.evaluate(() => window.lastCopied), 'https://www.youtube.com/watch?v=aaaaaaaaaaa&t=60s');
  await rows.nth(1).click();
  assert.deepEqual(await page.evaluate(() => [ytPlayer.videoId, ytPlayer.position]), ['aaaaaaaaaaa', 60]);
  assert.equal(await page.locator('#recent-message').innerText(), '');
  assert.equal(await page.evaluate(() => favoriteLists[0].tracks.length), 0, 'history playback does not add a local video');
  const recordSession = () => page.evaluate(async () => {
    const now = Date.now();
    const originalNow = Date.now;
    try {
      Date.now = () => now;
      recordListening();
      ytPlayer.position += 6;
      Date.now = () => now + 6000;
      recordListening();
    } finally {
      Date.now = originalNow;
    }
    listeningHistory.flushCurrent();
    await listeningHistory.queue;
    return listeningHistory.session.id;
  });
  const firstSession = await recordSession();
  await page.waitForFunction(() => document.querySelectorAll('#recent-list .recent-item').length === 3);
  await rows.last().click();
  assert.deepEqual(await page.evaluate(() => [ytPlayer.videoId, ytPlayer.position]), ['aaaaaaaaaaa', 60]);
  assert.notEqual(await recordSession(), firstSession, 'replaying the same video starts a new session');
  await page.waitForFunction(() => document.querySelectorAll('#recent-list .recent-item').length === 4);
  await page.getByRole('button', { name: 'Collapse recently played panel', exact: true }).click();
  assert.equal(await page.locator('#recent-window').isHidden(), true);
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  await toggle.click();
  await page.setViewportSize({ width: 320, height: 600 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  assert.ok(await page.locator('.player-layout').evaluate((element) => element.scrollWidth > element.clientWidth));
});

for (const [browserName, browserType] of [['Chromium', chromium], ['Firefox', firefox]]) {
test(`HIST moves between sides without changing the player height in ${browserName}`, { timeout: 20000 }, async (t) => {
  const origin = await serve(t, async (req, res) => {
    if (req.url === '/ErAudio.json') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    const asset = assets.get(req.url);
    if (!asset) return res.writeHead(404).end();
    const [file, type] = asset;
    res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
  });
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(origin);

  const player = page.locator('.main-window');
  const stack = page.locator('.winamp-container');
  const history = page.locator('#recent-window');
  const before = await player.boundingBox();
  await page.getByRole('button', { name: 'HIST', exact: true }).click();
  const checkLayout = async (side = 'right') => {
    const [mainBox, stackBox, historyBox] = await Promise.all([
      player.boundingBox(), stack.boundingBox(), history.boundingBox(),
    ]);
    if (side === 'left') assert.ok(historyBox.x + historyBox.width <= mainBox.x);
    else assert.ok(historyBox.x >= mainBox.x + mainBox.width);
    assert.equal(historyBox.y, stackBox.y);
    assert.equal(historyBox.height, stackBox.height);
    return mainBox;
  };
  const left = page.getByRole('button', { name: 'Move recently played to the left' });
  const right = page.getByRole('button', { name: 'Move recently played to the right' });
  assert.equal(await right.getAttribute('aria-pressed'), 'true');
  assert.equal((await checkLayout()).height, before.height);
  const rightBox = await player.boundingBox();
  await left.click();
  const leftBox = await checkLayout('left');
  assert.equal(leftBox.height, rightBox.height);
  assert.equal(leftBox.width, rightBox.width);
  assert.equal(await left.getAttribute('aria-pressed'), 'true');
  assert.equal(await right.getAttribute('aria-pressed'), 'false');
  await right.click();
  assert.equal((await checkLayout()).height, rightBox.height);
  await left.click();
  await page.setViewportSize({ width: 1400, height: 850 });
  assert.equal((await checkLayout('left')).height, 850);
  await page.getByRole('button', { name: 'YT', exact: true }).click();
  await checkLayout('left');
  await page.getByRole('button', { name: 'Collapse recently played panel' }).click();
  assert.equal(await history.isHidden(), true);
  assert.equal(await page.getByRole('button', { name: 'HIST', exact: true }).getAttribute('aria-pressed'), 'false');
  await page.reload();
  await page.getByRole('button', { name: 'HIST', exact: true }).click();
  await checkLayout('left');
  assert.equal(await left.getAttribute('aria-pressed'), 'true');
  await page.getByRole('button', { name: 'Collapse recently played panel' }).click();
  await page.setViewportSize({ width: 320, height: 600 });
  const narrowHeight = (await player.boundingBox()).height;
  await page.getByRole('button', { name: 'HIST', exact: true }).click();
  assert.equal((await checkLayout('left')).height, narrowHeight);
  await right.click();
  assert.equal((await checkLayout()).height, narrowHeight);
  await left.click();
  assert.equal((await checkLayout('left')).height, narrowHeight);
});
}

test('TOP highlights the active video and segment while playing or paused', { timeout: 20000 }, async (t) => {
  const origin = await serve(t, async (req, res) => {
    if (req.url === '/ErAudio.json') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    const asset = assets.get(req.url);
    if (!asset) return res.writeHead(404).end();
    const [file, type] = asset;
    res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(origin);
  await page.evaluate(async () => {
    await localHistoryReady;
    const markers = parseDescriptionMarkers('0:00 Opening\n0:20 Middle\n0:40 End', 60);
    const videoId = 'aaaaaaaaaaa';
    await localHistory.importData({
      type: 'eraudio-listening-history', version: 1,
      videos: [{ videoId, title: 'Test video', plays: 1, lastPlayed: Date.now(), ...markers }],
      spans: [{ videoId, start: 0, end: 60, playedAt: Date.now() }],
    });
    const { track } = addTrack(videoId);
    addTrack('bbbbbbbbbbb');
    window.YT = { PlayerState: { PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5, ENDED: 0 } };
    ytReady = true;
    ytPlayer = {
      state: -1,
      getVideoData() { return { video_id: this.videoId }; },
      getCurrentTime() { return this.position; },
      getDuration() { return 60; },
      getPlayerState() { return this.state; },
      setPlaybackRate() {},
      seekTo(position) { this.position = position; },
      loadVideoById({ videoId, startSeconds }) {
        this.videoId = videoId;
        this.position = startSeconds;
      },
      stopVideo() { this.state = YT.PlayerState.PAUSED; },
    };
    playTrack(null, { ...track, title: 'Test video', markers }, 5);
  });
  for (const name of ['YT', 'PL', 'TOP']) {
    await page.getByRole('button', { name, exact: true }).click();
  }
  await page.locator('#history-list [data-history-location="aaaaaaaaaaa:0"]').waitFor();
  const highlights = () => page.locator('.playlist-item.now-playing').evaluateAll((rows) => rows.map((row) => [
    row.closest('#history-list, #playlist-list, #marker-list').id,
    row.dataset.historyLocation ?? row.dataset.videoId ?? row.dataset.marker,
    row.getAttribute('aria-current'),
  ]));
  assert.deepEqual(await highlights(), []);
  await page.evaluate(() => {
    ytPlayer.state = YT.PlayerState.PLAYING;
    onPlayerStateChange({ data: ytPlayer.state });
  });
  assert.deepEqual(await highlights(), [
    ['history-list', 'aaaaaaaaaaa:0', 'time'], ['playlist-list', 'aaaaaaaaaaa', 'true'], ['marker-list', '0', 'time'],
  ]);

  await page.evaluate(() => seekPlayback(20));
  await page.locator('#history-list [data-history-location="aaaaaaaaaaa:20"].now-playing').waitFor();
  assert.deepEqual(await highlights(), [
    ['history-list', 'aaaaaaaaaaa:20', 'time'], ['playlist-list', 'aaaaaaaaaaa', 'true'], ['marker-list', '1', 'time'],
  ]);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  await page.locator('#history-list [data-history-location="aaaaaaaaaaa:20"]').click({ button: 'right' });
  const copyMenu = page.getByRole('menu', { name: 'List item actions' });
  assert.equal(await copyMenu.getByRole('menuitem', { name: 'COPY TEXT' }).isVisible(), true);
  assert.equal(await copyMenu.getByRole('menuitem', { name: 'COPY ERAUDIO LINK' }).isVisible(), true);
  assert.equal(await copyMenu.getByRole('menuitem', { name: 'COPY YOUTUBE LINK' }).isVisible(), true);
  assert.equal(await copyMenu.getByRole('menuitem', { name: 'REMOVE FROM VIDEOS', includeHidden: true }).isHidden(), true);
  await copyMenu.getByRole('menuitem', { name: 'COPY ERAUDIO LINK' }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()),
    'https://eraudio.ericangleton.com/aaaaaaaaaaa?t=20s&autoplay=1');
  await page.locator('#history-list [data-history-location="aaaaaaaaaaa:20"]').click({ button: 'right' });
  await copyMenu.getByRole('menuitem', { name: 'COPY YOUTUBE LINK' }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'https://www.youtube.com/watch?v=aaaaaaaaaaa&t=20s');
  await page.locator('#marker-list [data-marker="1"]').click({ button: 'right' });
  await copyMenu.getByRole('menuitem', { name: 'COPY ERAUDIO LINK' }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()),
    'https://eraudio.ericangleton.com/aaaaaaaaaaa?t=20s&autoplay=1');
  await page.locator('#marker-list [data-marker="1"]').click({ button: 'right' });
  await copyMenu.getByRole('menuitem', { name: 'COPY YOUTUBE LINK' }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'https://www.youtube.com/watch?v=aaaaaaaaaaa&t=20s');
  await page.locator('#playlist-list [data-video-id="aaaaaaaaaaa"]').click({ button: 'right' });
  await copyMenu.getByRole('menuitem', { name: 'COPY ERAUDIO LINK' }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()),
    'https://eraudio.ericangleton.com/aaaaaaaaaaa?autoplay=1');
  await page.locator('#playlist-list [data-video-id="aaaaaaaaaaa"]').click({ button: 'right' });
  await copyMenu.getByRole('menuitem', { name: 'COPY YOUTUBE LINK' }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'https://www.youtube.com/watch?v=aaaaaaaaaaa');
  await page.locator('#history-list [data-history-location="aaaaaaaaaaa:20"]').click({ button: 'right' });
  await copyMenu.getByRole('menuitem', { name: 'COPY TEXT' }).click();
  assert.match(await page.evaluate(() => navigator.clipboard.readText()),
    /^\d+\. Test video \/ \[00:20\] Middle \/ LISTENS \d+ \/ LISTEN TIME \d+:\d+ \/ DURATION 00:20$/);

  const segments = page.getByRole('radio', { name: 'SEGMENTS', exact: true });
  const videos = page.getByRole('radio', { name: 'VIDEOS', exact: true });
  assert.equal(await segments.isChecked(), true);
  await segments.press('ArrowRight');
  assert.equal(await videos.isChecked(), true);
  await page.locator('#history-list [aria-current="true"]').waitFor();
  await page.locator('#history-list [aria-current="true"]').click({ button: 'right' });
  await copyMenu.getByRole('menuitem', { name: 'COPY ERAUDIO LINK' }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()),
    'https://eraudio.ericangleton.com/aaaaaaaaaaa?autoplay=1');
  assert.deepEqual(await highlights(), [
    ['history-list', 'aaaaaaaaaaa:0', 'true'], ['playlist-list', 'aaaaaaaaaaa', 'true'], ['marker-list', '1', 'time'],
  ]);

  await page.evaluate(() => {
    ytPlayer.state = YT.PlayerState.PAUSED;
    onPlayerStateChange({ data: ytPlayer.state });
  });
  assert.deepEqual(await highlights(), [['history-list', 'aaaaaaaaaaa:0', 'true']]);
  await videos.press('ArrowLeft');
  await page.locator('#history-list [data-history-location="aaaaaaaaaaa:20"].now-playing').waitFor();
  assert.deepEqual(await highlights(), [['history-list', 'aaaaaaaaaaa:20', 'time']]);
  await page.evaluate(() => seekPlayback(45));
  await page.locator('#history-list [data-history-location="aaaaaaaaaaa:40"].now-playing').waitFor();
  assert.deepEqual(await highlights(), [['history-list', 'aaaaaaaaaaa:40', 'time']]);
  await page.evaluate(() => {
    pendingSavedLocationCue = { player: ytPlayer, track: playingTrack, position: 20, duration: 60 };
    ytPlayer.position = 0;
    ytPlayer.state = YT.PlayerState.CUED;
    onPlayerStateChange({ data: ytPlayer.state });
  });
  await page.locator('#history-list [data-history-location="aaaaaaaaaaa:20"].now-playing').waitFor();
  assert.deepEqual(await highlights(), [['history-list', 'aaaaaaaaaaa:20', 'time']]);
  await page.evaluate(() => {
    ytPlayer.videoId = 'bbbbbbbbbbb';
    ytPlayer.state = YT.PlayerState.PAUSED;
    onPlayerStateChange({ data: ytPlayer.state });
  });
  assert.deepEqual(await highlights(), []);
  await page.evaluate(() => {
    ytPlayer.videoId = 'aaaaaaaaaaa';
    onPlayerStateChange({ data: ytPlayer.state });
  });
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await page.waitForTimeout(500);
  assert.deepEqual(await highlights(), []);
});

function waitForTop(page, mode, entries) {
  const expected = entries.map(([name, count, seconds, start = 0], rank) => [
    `${ids[name]}:${start}`,
    `${rank + 1}. Video ${name.toUpperCase()}${mode === 'LISTENS'
      ? ` / [00:${String(start).padStart(2, '0')}] ${start ? 'Next' : 'Opening'}` : ''}`,
    `${mode} ${count} / LISTEN TIME 00:${seconds}`,
  ]);
  return page.waitForFunction((wanted) => {
    const buttons = Array.from(document.querySelectorAll('#history-list button'));
    const rows = buttons.map((button) => [
      button.dataset.historyLocation,
      `${button.querySelector('.history-rank').textContent}. ${button.querySelector('.history-title').textContent}`,
      `${document.querySelector('[data-history-sort="listens"]').textContent.split(' ')[0]} ${button.querySelector('.history-count').textContent} / LISTEN TIME ${button.querySelector('.history-time').textContent}`,
    ]);
    return JSON.stringify(rows) === JSON.stringify(wanted);
  }, expected, { timeout: 8000 }).catch(async (error) => {
    const actual = await page.locator('#history-window').innerText();
    throw new Error(`TOP did not show ${JSON.stringify(expected)}.\nActual:\n${actual}`, { cause: error });
  });
}

async function importHistory(page, data) {
  const uploaded = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/rows' && response.request().method() === 'POST');
  await page.locator('#history-file').setInputFiles({
    name: 'synthetic-history.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)),
  });
  assert.equal((await uploaded).status(), 200);
  await page.locator('#account-sign-out:enabled').waitFor();
}

test('combined authorization connects the browser to the real history Worker', { timeout: 20000 }, async (t) => {
  const db = testDatabase();
  t.after(() => db.close());
  const env = { GOOGLE_CLIENT_ID: audience, GOOGLE_CLIENT_SECRET: 'test-secret', HISTORY_DB: db };
  const endpoint = await serve(t, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = new Request(new URL(req.url, endpoint), {
      method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined,
    });
    const response = await worker.fetch(request, env);
    res.writeHead(response.status, Object.fromEntries(response.headers))
      .end(Buffer.from(await response.arrayBuffer()));
  });
  const origin = await serve(t, async (req, res) => {
    const { pathname } = new URL(req.url, origin);
    if (pathname === '/ErAudio.json') return res.writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ historySync: { endpoint, googleClientId: audience, combinedGoogleSignIn: true } }));
    const asset = assets.get(pathname);
    if (!asset) return res.writeHead(404).end();
    const [file, type] = asset;
    res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
  });
  env.APP_ORIGINS = origin;
  let grantedScope = 'openid email https://www.googleapis.com/auth/youtube.readonly';
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (url === 'https://www.googleapis.com/oauth2/v3/certs') {
      return Response.json({ keys: [jwk] }, { headers: { 'Cache-Control': 'max-age=3600' } });
    }
    assert.equal(url, 'https://oauth2.googleapis.com/token');
    assert.equal(init.body.get('code'), 'one-time-code');
    assert.equal(init.body.get('redirect_uri'), origin);
    return Response.json({ id_token: token('10000001'), access_token: 'youtube-test-token',
      scope: grantedScope });
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript(() => {
    window.google = { accounts: { id: {
      initialize() {}, renderButton() {}, cancel() {}, prompt() {}, disableAutoSelect() {},
    }, oauth2: { initCodeClient(options) {
      return { requestCode() { queueMicrotask(() => options.callback({ code: 'one-time-code' })); } };
    } } } };
  });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if ([origin, endpoint].includes(url.origin)) return route.continue();
    if (url.hostname === 'www.googleapis.com' && url.pathname.endsWith('/channels')) {
      return route.fulfill({ json: { items: [{ snippet: { title: 'Test channel' } }] } });
    }
    if (url.hostname === 'www.googleapis.com' && url.pathname.endsWith('/playlists')) {
      return route.fulfill({ json: { items: [] } });
    }
    return route.abort();
  });
  await page.goto(origin);
  await page.getByRole('button', { name: 'AUTHORIZE GOOGLE AND YOUTUBE' }).click();
  await page.waitForFunction(() => historySync?.token && youtubeAccessToken === 'youtube-test-token');
  assert.equal(await page.evaluate(() => Boolean(historySync.account)), true);
  await page.waitForFunction(() => document.querySelector('#youtube-login-label').textContent.includes('Test channel'));
  const accountData = fixture([['a', Date.now()]]);
  const localData = fixture([['b', Date.now()]]);
  await page.evaluate(async ({ accountData, localData }) => {
    await localHistory.importData(localData);
    await listeningHistory.importData(accountData);
    await syncHistory();
  }, { accountData, localData });
  assert.ok((await db.prepare('SELECT count(*) AS count FROM history_rows').bind().first()).count > 0);
  await page.locator('#account-sign-out:enabled').click();
  assert.ok((await db.prepare('SELECT count(*) AS count FROM history_rows').bind().first()).count > 0);
  await page.getByRole('button', { name: 'AUTHORIZE GOOGLE AND YOUTUBE' }).click();
  await page.waitForFunction(() => historySync?.token && youtubeAccessToken === 'youtube-test-token' && !historySyncBusy);
  await page.locator('#btn-hist').click();
  await page.getByRole('button', { name: 'MANAGE HISTORY' }).click();
  const manageDialog = page.getByRole('dialog', { name: 'MANAGE LISTENING HISTORY' });
  assert.match(await manageDialog.locator('#history-manage-scope').innerText(), /synced history.*other browsers.*signed-out history is not deleted/i);
  await manageDialog.getByLabel('Type DELETE HISTORY to enable deletion').fill('DELETE HISTORY');
  await manageDialog.getByRole('button', { name: 'DELETE HISTORY', exact: true }).click();
  await page.waitForFunction(() => !historySyncBusy);
  assert.equal((await db.prepare('SELECT count(*) AS count FROM history_rows').bind().first()).count, 0);
  assert.equal((await page.evaluate(() => localHistory.getAll())).spans.length, 1);
  await page.locator('#account-sign-out:enabled').click();
  grantedScope = 'openid email';
  await page.getByRole('button', { name: 'AUTHORIZE GOOGLE AND YOUTUBE' }).click();
  await page.waitForFunction(() => historySync?.token && !historySyncBusy);
  assert.equal(await page.evaluate(() => youtubeAccessToken), '');
  assert.equal(await page.getByRole('button', { name: 'CONNECT YOUTUBE', exact: true }).isVisible(), true);
  assert.match(await page.locator('#login-notice-message').innerText(), /TOP is connected/);
});

test('desktop sign-in asks about persistence and keeps history tied to the selected account', { timeout: 20000 }, async (t) => {
  const db = testDatabase();
  t.after(() => db.close());
  const desktopAudience = 'desktop.apps.googleusercontent.com';
  const env = { GOOGLE_CLIENT_ID: audience, GOOGLE_DESKTOP_CLIENT_ID: desktopAudience, HISTORY_DB: db };
  const endpoint = await serve(t, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = new Request(new URL(req.url, endpoint), {
      method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined,
    });
    const response = await worker.fetch(request, env);
    res.writeHead(response.status, Object.fromEntries(response.headers))
      .end(Buffer.from(await response.arrayBuffer()));
  });
  const origin = await serve(t, async (req, res) => {
    const { pathname } = new URL(req.url, origin);
    if (pathname === '/ErAudio.json') return res.writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ historySync: { endpoint, googleClientId: audience } }));
    const asset = assets.get(pathname);
    if (!asset) return res.writeHead(404).end();
    const [file, type] = asset;
    res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
  });
  env.APP_ORIGINS = origin;
  t.mock.method(globalThis, 'fetch', (url) => {
    assert.equal(url, 'https://www.googleapis.com/oauth2/v3/certs');
    return Response.json({ keys: [jwk] }, { headers: { 'Cache-Control': 'max-age=3600' } });
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript(({ first, other }) => {
    window.desktopAuthTest = { calls: [], next: first, remember: false, failSignOut: false };
    window.confirm = () => window.desktopAuthTest.remember;
    window.ErAudioDesktop = {
      playbackState() {}, playbackError() {},
      async googleSignIn(youtube, remember) {
        window.desktopAuthTest.calls.push(['signIn', youtube, remember]);
        window.desktopAuthTest.pendingRemember = remember;
        return { credential: youtube ? other : window.desktopAuthTest.next, accessToken: youtube ? 'youtube-test' : null };
      },
      async googleCommit() {
        window.desktopAuthTest.calls.push(['commit']);
        if (window.desktopAuthTest.pendingRemember) localStorage.setItem('test:desktop-saved', 'true');
        else localStorage.removeItem('test:desktop-saved');
      },
      async googleRefresh() {
        window.desktopAuthTest.calls.push(['refresh']);
        return localStorage.getItem('test:desktop-saved') ? { credential: first, accessToken: null } : null;
      },
      async googleSignOut() {
        window.desktopAuthTest.calls.push(['signOut']);
        if (window.desktopAuthTest.failSignOut) throw new Error('test vault failure');
        localStorage.removeItem('test:desktop-saved');
      },
    };
  }, {
    first: token('10000001', { aud: desktopAudience }),
    other: token('10000002', { aud: desktopAudience }),
  });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    return [origin, endpoint].includes(url.origin) ? route.continue() : route.abort();
  });
  await page.goto(origin);
  const signIn = page.locator('#account-google-button').getByRole('button', { name: 'Sign in with Google' });
  await signIn.click();
  await page.waitForFunction(() => historySync?.token && !historySyncBusy);
  assert.deepEqual(await page.evaluate(() => window.desktopAuthTest.calls.slice(0, 2)), [
    ['signIn', false, false], ['commit'],
  ]);
  const account = await page.evaluate(() => historySync.account);
  await page.locator('#youtube-login').click();
  await page.waitForFunction(() => document.querySelector('#login-notice-message').textContent.includes('different Google account'));
  assert.equal(await page.evaluate(() => historySync.account), account);
  assert.equal(await page.evaluate(() => window.desktopAuthTest.calls.filter(([name]) => name === 'commit').length), 1);
  assert.equal(await page.evaluate(() => youtubeAccessToken), '');
  await page.evaluate(() => { window.desktopAuthTest.failSignOut = true; });
  await page.locator('#account-sign-out:enabled').click();
  await page.waitForFunction(() => !historySync);
  assert.match(await page.locator('#history-sync-status').textContent(), /could not remove the saved sign-in/i);
  assert.match(await page.locator('#login-notice-message').textContent(), /Credential Manager/i);
  await page.evaluate(() => { window.desktopAuthTest.failSignOut = false; window.desktopAuthTest.remember = true; });
  await signIn.click();
  await page.waitForFunction(() => historySync?.token && !historySyncBusy);
  assert.deepEqual(await page.evaluate(() => window.desktopAuthTest.calls.at(-2)), ['signIn', false, true]);
  await page.reload();
  await page.waitForFunction(() => historySync?.token && !historySyncBusy);
  assert.deepEqual(await page.evaluate(() => window.desktopAuthTest.calls), [['refresh']]);
  await page.locator('#account-sign-out:enabled').click();
  await page.waitForFunction(() => !historySync);
  assert.equal(await page.evaluate(() => localStorage.getItem('test:desktop-saved')), null);
});

test('TOP and HIST converge in both directions across Chromium and Firefox', { timeout: 45000 }, async (t) => {
  const db = testDatabase();
  t.after(() => db.close());
  const env = { GOOGLE_CLIENT_ID: audience, HISTORY_DB: db };
  const uploadedRows = [];
  const endpoint = await serve(t, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.method === 'POST' && req.url === '/rows') {
      uploadedRows.push(...JSON.parse(Buffer.concat(chunks).toString()).rows);
    }
    const request = new Request(new URL(req.url, endpoint), {
      method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined,
    });
    const response = await worker.fetch(request, env);
    res.writeHead(response.status, Object.fromEntries(response.headers))
      .end(Buffer.from(await response.arrayBuffer()));
  });
  const origin = await serve(t, async (req, res) => {
    const { pathname } = new URL(req.url, origin);
    if (pathname === '/ErAudio.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ historySync: { endpoint, googleClientId: audience } }));
      return;
    }
    const asset = assets.get(pathname);
    if (!asset) return res.writeHead(404).end();
    const [file, type] = asset;
    res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
  });
  env.APP_ORIGINS = origin;
  t.mock.method(globalThis, 'fetch', (url) => {
    assert.equal(url, 'https://www.googleapis.com/oauth2/v3/certs');
    return Response.json({ keys: [jwk] }, { headers: { 'Cache-Control': 'max-age=3600' } });
  });

  async function openBrowser(engine) {
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if ([origin, endpoint].includes(url.origin)) return route.continue();
      if (url.href !== 'https://accounts.google.com/gsi/client') return route.abort();
      return route.fulfill({
        contentType: 'text/javascript',
        body: `window.google = { accounts: { id: {
          initialize({ callback }) { this.callback = callback; },
          disableAutoSelect() {},
          cancel() {},
          prompt() {},
          renderButton(parent, options) {
            parent.style.display = 'block';
            const button = document.createElement('button');
            button.textContent = 'Sign in with Google';
            button.onclick = () => {
              options.click_listener();
              this.callback({ credential: ${JSON.stringify(token('10000001'))} });
            };
            parent.append(button);
          }
        } } };`,
      });
    });
    await page.goto(origin);
    const top = page.locator('#btn-hist');
    await top.click();
    const signIn = page.locator('#account-google-button').getByRole('button', { name: 'Sign in with Google', exact: true });
    const signOut = page.locator('#account-sign-out');
    const help = page.locator('#history-sync-help');
    const view = page.locator('#history-view');
    const assertToolbarOrder = async () => {
      const [helpBox, viewBox] = await Promise.all(
        [help, view].map((button) => button.boundingBox()),
      );
      assert.ok(helpBox && viewBox);
      assert.ok(helpBox.x + helpBox.width <= viewBox.x);
      const centerY = ({ y, height }) => y + height / 2;
      assert.ok(Math.abs(centerY(helpBox) - centerY(viewBox)) <= 1);
    };
    await signIn.waitFor();
    await assertToolbarOrder();
    await signIn.click();
    await help.click();
    await page.locator('#history-help-panel').getByText('Private history synced.', { exact: true }).waitFor().catch(async (error) => {
      throw new Error(`Could not sign into local sync: ${await page.locator('#history-sync-status').innerText()}`, { cause: error });
    });
    await page.locator('#account-google-button button').waitFor({ state: 'hidden' });
    await signOut.waitFor({ state: 'visible' });
    await help.click();
    await assertToolbarOrder();
    return { page, top, signIn, signOut };
  }

  async function reopenTop({ top }) {
    await top.click();
    await top.click();
  }

  const first = await openBrowser(chromium);
  const second = await openBrowser(firefox);
  await importHistory(first.page, fixture([['z', 100], ['b', 200]]));
  await reopenTop(second);
  const initial = [['b', 1, 10], ['z', 1, 10]];
  await Promise.all([first, second].map(({ page }) => waitForTop(page, 'LISTENS', initial)));
  const recentIds = (page) => page.locator('#recent-list .recent-item').evaluateAll((buttons) =>
    buttons.map((button) => button.dataset.videoId));
  await Promise.all([first, second].map(async ({ page }) => {
    await page.locator('#btn-recent').click();
    await page.waitForFunction(() => document.querySelectorAll('#recent-list .recent-item').length === 2);
    assert.deepEqual(await recentIds(page), ['bbbbbbbbbbb', 'zzzzzzzzzzz']);
  }));

  const sharedBrowser = await chromium.launch();
  t.after(() => sharedBrowser.close());
  const shared = await sharedBrowser.newPage();
  shared.setDefaultTimeout(8000);
  const sharedCredentials = [];
  let sharedOffline = false;
  await shared.route('**/*', (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === endpoint) {
      if (sharedOffline) return route.abort();
      const credential = request.headers().authorization;
      if (credential) sharedCredentials.push(credential);
      return route.continue();
    }
    if (url.origin === origin) return route.continue();
    return route.abort();
  });
  await shared.goto(origin);
  await shared.locator('#btn-hist').click();
  await shared.locator('#history-sync-help').click();
  await shared.getByRole('button', { name: 'USE SHARED COMPUTER' }).click();
  await shared.waitForFunction(() => document.querySelector('#shared-pair-code').textContent.length > 0);
  const code = await shared.locator('#shared-pair-code').textContent();
  assert.match(code, /^[0-9a-f]{8}-[A-Za-z0-9_-]{22}$/);
  await first.page.locator('#history-sync-help').click();
  await first.page.getByRole('button', { name: 'APPROVE SHARED COMPUTER' }).click();
  await first.page.getByLabel('PAIRING CODE').fill(code);
  await first.page.getByRole('button', { name: 'APPROVE', exact: true }).click();
  await shared.locator('#history-help-panel').getByText('Shared-computer history synced.', { exact: false }).waitFor();
  await waitForTop(shared, 'LISTENS', initial);
  assert.equal(await shared.locator('#history-manage').isDisabled(), true);
  assert.ok(sharedCredentials.length > 0);
  assert.ok(sharedCredentials.every((credential) => credential.startsWith('Bearer ers_')));
  assert.ok(sharedCredentials.every((credential) => !credential.includes(code)));
  assert.equal(await shared.locator('#account-label').innerText(), 'SHARED SESSION');
  assert.equal(await shared.locator('#account-google').isHidden(), true);
  assert.equal(await shared.locator('#youtube-login').isDisabled(), true);
  await shared.locator('#account-sign-out').click();
  await shared.waitForFunction(() => document.querySelector('#history-sync-status').textContent
    .includes('local history copy and unsynced listens remain'));
  await first.page.locator('#history-sync-help').click();

  await importHistory(second.page, fixture([['a', 300], ['z', 400], ['b', 500, 10]]));
  await reopenTop(first);
  const segments = [['z', 2, 20], ['a', 1, 10], ['b', 1, 10], ['b', 1, 10, 10]];
  await Promise.all([first, second].map(async ({ page }) => {
    await page.waitForFunction(() => document.querySelectorAll('#recent-list .recent-item').length === 5);
    assert.deepEqual(await recentIds(page), ['bbbbbbbbbbb', 'zzzzzzzzzzz', 'aaaaaaaaaaa', 'bbbbbbbbbbb', 'zzzzzzzzzzz']);
    await waitForTop(page, 'LISTENS', segments);
    await page.getByRole('radio', { name: 'VIDEOS', exact: true }).click();
    await waitForTop(page, 'PLAYS', [['b', 2, 20], ['z', 2, 20], ['a', 1, 10]]);
  }));
  const fixedNow = await first.page.evaluate(() => new Date(2026, 2, 9, 12).getTime());
  await Promise.all([first, second].map(({ page }) => page.evaluate((now) => {
    window.realDateNow = Date.now;
    Date.now = () => now;
  }, fixedNow)));
  const recent = fixture([['a', fixedNow - 3600000]]);
  Object.assign(recent.spans[0], {
    sessionId: '00000000-0000-0000-0000-000000000001',
    sessionStartedAt: fixedNow - 3600000, playedUntil: fixedNow - 3590000,
  });
  await importHistory(first.page, recent);
  await reopenTop(second);
  await Promise.all([first, second].map(async ({ page }) => {
    await page.getByLabel('TIME PERIOD').selectOption('today');
    await waitForTop(page, 'PLAYS', [['a', 1, 10]]);
  }));
  await first.signOut.click();
  await first.signIn.waitFor({ state: 'visible' });
  await first.signOut.waitFor({ state: 'hidden' });
  await first.page.waitForFunction(() => document.querySelectorAll('#recent-list .recent-item').length === 0);
  assert.match(await first.page.locator('#recent-sync-status').innerText(), /Signed out/);

  await shared.getByRole('button', { name: 'USE SHARED COMPUTER' }).click();
  await shared.waitForFunction(() => document.querySelector('#shared-pair-code').textContent.length > 0);
  await second.page.locator('#history-sync-help').click();
  await second.page.getByRole('button', { name: 'APPROVE SHARED COMPUTER' }).click();
  await second.page.getByLabel('PAIRING CODE').fill(await shared.locator('#shared-pair-code').textContent());
  await second.page.getByRole('button', { name: 'APPROVE', exact: true }).click();
  await shared.locator('#history-help-panel').getByText('Shared-computer history synced.', { exact: false }).waitFor();
  await shared.locator('#account-sign-out:enabled').waitFor();
  sharedOffline = true;
  await shared.locator('#history-file').setInputFiles({
    name: 'offline-history.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(fixture([['a', 999]]))),
  });
  await shared.waitForFunction(() => document.querySelector('#history-message').textContent.includes('Imported'));
  await shared.locator('#account-sign-out:enabled').waitFor();
  await shared.locator('#account-sign-out').click();
  await shared.waitForFunction(() => document.querySelector('#history-sync-status').textContent
    .includes('could not be revoked'));
  sharedOffline = false;
  second.page.once('dialog', (dialog) => dialog.accept());
  await second.page.getByRole('button', { name: 'REVOKE SHARED SESSIONS' }).click();
  await second.page.getByText('All shared-computer sessions were revoked.', { exact: true }).waitFor();
  await shared.getByRole('button', { name: 'USE SHARED COMPUTER' }).click();
  await shared.waitForFunction(() => document.querySelector('#shared-pair-code').textContent.length > 0);
  await second.page.getByRole('button', { name: 'APPROVE SHARED COMPUTER' }).click();
  await second.page.getByLabel('PAIRING CODE').fill(await shared.locator('#shared-pair-code').textContent());
  await second.page.getByRole('button', { name: 'APPROVE', exact: true }).click();
  await shared.locator('#history-help-panel').getByText('Shared-computer history synced.', { exact: false }).waitFor();
  await reopenTop(second);
  await second.page.waitForFunction(async () => (await readHistory()).spans
    .some((span) => span.videoId === 'aaaaaaaaaaa' && span.playedAt === 999));
  await Promise.all([first, second].map(({ page }) => page.evaluate(() => { Date.now = window.realDateNow; })));
  await second.page.locator('#btn-pl').click();
  await second.page.locator('#show-local-audio').click();
  await second.page.locator('#local-audio-files').setInputFiles({
    name: 'account-tone.mp3', mimeType: 'audio/mpeg',
    buffer: await readFile(new URL('./fixtures/tone.mp3', import.meta.url)),
  });
  const localTrack = second.page.locator('#local-audio-list [data-source="mp3"]');
  await localTrack.waitFor();
  await localTrack.click();
  await second.page.waitForFunction(() => !localAudio.paused && localAudio.currentTime >= 5.5);
  await second.page.locator('.transport-btn[data-action="play"]').click();
  await second.page.waitForFunction(async () => (await listeningHistory.getAll()).videos.some((video) => video.source === 'mp3'));
  await second.page.waitForFunction(() => !historySyncBusy);
  await second.page.evaluate(() => syncHistory());
  await first.signIn.click();
  await first.page.waitForFunction(() => Boolean(historySync?.token) && !historySyncBusy);
  await first.page.evaluate(() => syncHistory());
  await first.page.waitForFunction(async () => (await readHistory()).videos.some((video) => video.source === 'mp3'));
  const localRows = uploadedRows.filter(({ data }) => data.videoId.startsWith('file_'));
  assert.ok(localRows.some(({ type, data }) => type === 'video' && data.title === 'account-tone.mp3'));
  assert.ok(localRows.every(({ data }) => !JSON.stringify(data).includes('\\')));
});
