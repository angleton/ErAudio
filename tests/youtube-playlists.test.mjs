import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { chromium, firefox } from 'playwright';

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/updates/web.js', ['updates/web.js', 'text/javascript']],
  ['/updates/playback.js', ['updates/playback.js', 'text/javascript']],
  ['/updates/updates.css', ['updates/updates.css', 'text/css']],
  ['/history.js', ['history.js', 'text/javascript']],
  ['/history-sync.js', ['history-sync.js', 'text/javascript']],
  ['/local-audio.js', ['local-audio.js', 'text/javascript']],
  ['/bpm/tempo.js', ['bpm/tempo.js', 'text/javascript']],
  ['/visualizer/spectrum.js', ['visualizer/spectrum.js', 'text/javascript']],
  ['/visualizer/drawn-spectrum.js', ['visualizer/drawn-spectrum.js', 'text/javascript']],
  ['/skin/vendor/fflate.js', ['skin/vendor/fflate.js', 'text/javascript']],
  ['/skin/skin.js', ['skin/skin.js', 'text/javascript']],
  ['/styles.css', ['styles.css', 'text/css']],
]);
const playerScript = `
  window.playerEvents = [];
  window.YT = {
    Player: class {
      constructor(id, options) {
        this.state = -1;
        this.rate = 1;
        this.availableRates = [0.5, 1, 1.25, 1.5, 2];
        this.options = options;
        window.playerOptions = options;
        const frame = document.createElement('iframe');
        frame.id = id;
        frame.title = 'YouTube video player';
        document.getElementById(id).replaceWith(frame);
        queueMicrotask(() => options.events.onReady());
      }
      setVolume() {}
      setPlaybackRate(requested) {
        const supported = this.availableRates.filter((rate) => requested >= 1
          ? rate >= 1 && rate <= requested : rate <= 1 && rate >= requested);
        const rate = requested >= 1 ? Math.max(...supported) : Math.min(...supported);
        if (rate === this.rate) return;
        this.rate = rate;
        queueMicrotask(() => this.options.events.onPlaybackRateChange({ data: rate }));
      }
      getPlaybackRate() { return this.rate; }
      getAvailablePlaybackRates() { return this.availableRates; }
      loadVideoById(video) {
        this.videoId = typeof video === 'string' ? video : video.videoId;
        this.position = typeof video === 'string' ? 0 : (video.startSeconds ?? 0);
        this.rate = 1;
        if (window.blockAutoplay) {
          this.state = -1;
          window.playerEvents.push(['blocked', this.videoId]);
          queueMicrotask(() => this.options.events.onAutoplayBlocked());
          return;
        }
        this.state = 1;
        window.playerEvents.push(['play', this.videoId]);
      }
      cueVideoById(video) {
        this.videoId = typeof video === 'string' ? video : video.videoId;
        this.position = typeof video === 'string' ? 0 : (video.startSeconds ?? 0);
        this.rate = 1; this.state = 5; window.playerEvents.push(['cue', video]);
      }
      getPlayerState() { return this.state; }
      getDuration() { return this.duration || 0; }
      getCurrentTime() { return this.position || 0; }
      seekTo(position) { this.position = position; window.playerEvents.push(['seek', position]); }
      getVideoData() { return { video_id: this.videoId }; }
      playVideo() {
        if (window.blockManualPlayback) {
          this.state = -1;
          window.playerEvents.push(['blocked', this.videoId]);
          queueMicrotask(() => this.options.events.onAutoplayBlocked());
          return;
        }
        this.state = 1;
      }
      pauseVideo() { this.state = 2; }
      stopVideo() { this.state = -1; }
    },
    PlayerState: { PLAYING: 1, PAUSED: 2, CUED: 5, BUFFERING: 3, ENDED: 0 },
  };
  window.onYouTubeIframeAPIReady();
`;

function item(id, videoId, title) {
  return { id, snippet: { title }, contentDetails: { videoId } };
}

async function setup(t, initScript, { unifiedSignIn = false, combinedSignIn = false, productionSignIn = false,
  browserType = chromium, reducedMotion, speedConfig = {}, siteRoot = false, initialPath = '/', openFile = false } = {}) {
  const productionHistory = productionSignIn
    ? JSON.parse(await readFile(new URL('../ErAudio.json', import.meta.url), 'utf8')).historySync : null;
  const server = createServer(async (req, res) => {
    try {
      let path = new URL(req.url, 'http://localhost').pathname;
      if (siteRoot && path === '/') {
        const home = await readFile(new URL('../site/index.njk', import.meta.url), 'utf8');
        return res.writeHead(200, { 'Content-Type': 'text/html' }).end(home.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, ''));
      }
      if (siteRoot && path.startsWith('/eraudio/')) path = `/${path.slice('/eraudio/'.length)}`;
      if (path === '/ErAudio.json') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(
        { ...speedConfig, ...(unifiedSignIn || combinedSignIn || productionSignIn
          ? { historySync: { ...productionHistory, endpoint: 'https://history.example.test',
            googleClientId: 'test.apps.googleusercontent.com',
            ...(!productionSignIn ? { combinedGoogleSignIn: combinedSignIn } : {}) } } : {}) },
      ));
      const asset = assets.get(path);
      if (!asset) return res.writeHead(404).end();
      const [file, type] = asset;
      res.writeHead(200, { 'Content-Type': type }).end(await readFile(new URL(`../${file}`, import.meta.url)));
    } catch (error) {
      res.writeHead(500).end(error.message);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  if (reducedMotion) await page.emulateMedia({ reducedMotion });
  if (initScript) await page.addInitScript(initScript);
  const requests = [];
  const historyRequests = [];
  let historyStateStatus = 200;
  let releaseSlow;
  const slowGate = new Promise((resolve) => { releaseSlow = resolve; });
  t.after(releaseSlow);
  await page.addInitScript(() => {
    window.oauthRequests = [];
    window.oauthScopes = [];
    window.oauthActivations = [];
    window.oauthCallbacks = [];
    window.codeRequests = [];
    window.identityPrompts = 0;
    window.google = {
      accounts: {
        id: {
          initialize(options) { this.options = options; },
          renderButton(parent, options) {
            const button = document.createElement('button');
            button.textContent = 'Sign in with Google';
            button.onclick = () => {
              options.click_listener?.();
              this.options.callback({ credential: 'history-id-token', select_by: 'btn' });
            };
            parent.append(button);
          },
          prompt() {
            window.identityPrompts++;
            if (window.autoIdentity) this.options.callback({ credential: 'history-id-token', select_by: 'auto' });
          },
          cancel() { window.identityCancelled = true; },
          disableAutoSelect() { window.identityAutoSelectDisabled = true; },
        },
        oauth2: {
          initCodeClient: (options) => ({
            requestCode: () => {
              window.codeRequests.push({ client_id: options.client_id, scope: options.scope,
                active: navigator.userActivation.isActive });
              window.codeCallback = options.callback;
              if (!window.deferCode) queueMicrotask(() => {
                if (window.codePopupError) options.error_callback({ type: 'popup_failed_to_open' });
                else options.callback(window.codeError ? { error: 'access_denied' } : { code: 'test-code' });
              });
            },
          }),
          initTokenClient: ({ callback, client_id, scope, error_callback }) => ({
            requestAccessToken: (options) => {
              window.oauthRequests.push({ client_id, ...options });
              window.oauthScopes.push(scope);
              window.oauthActivations.push(navigator.userActivation.isActive);
              window.oauthCallbacks.push(callback);
              if (window.youtubeThrow) throw new Error('Authorization could not start');
              if (window.youtubePopupError) error_callback({ type: 'popup_failed_to_open' });
              else if (!window.deferYouTube) callback(window.youtubeError
                ? { error: 'consent_required' } : { access_token: 'test-token',
                  scope: window.youtubeGrantedScope ?? 'https://www.googleapis.com/auth/youtube.readonly' });
            },
          }),
        },
      },
    };
  });
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin || (openFile && url.protocol === 'file:')) return route.continue();
    if (url.hostname === 'history.example.test') {
      historyRequests.push({ path: url.pathname, authorization: request.headers().authorization });
      if (url.pathname === '/google-code') {
        assert.equal(request.headers()['x-requested-with'], 'XmlHttpRequest');
        assert.deepEqual(request.postDataJSON(), { code: 'test-code' });
        return route.fulfill({ json: { credential: 'history-id-token', accessToken: 'test-token' } });
      }
      if (url.pathname === '/state') return route.fulfill({ status: historyStateStatus, json: {
        account: 'account-a', email: 'listener@example.test', epoch: 1, revision: 0, periodHistory: true,
      } });
      if (url.pathname === '/rows') return route.fulfill({ json: { rows: [], next: null } });
      return route.fulfill({ json: { now: Math.floor(Date.now() / 1000) } });
    }
    if (url.href === 'https://www.youtube.com/iframe_api') {
      return route.fulfill({ contentType: 'text/javascript', body: playerScript });
    }
    if (url.hostname === 'www.youtube.com' && url.pathname === '/oembed') {
      return route.fulfill({ json: { title: 'Local video' } });
    }
    if (url.hostname !== 'www.googleapis.com' || !url.pathname.startsWith('/youtube/v3/')) return route.abort();
    const path = url.pathname.split('/').pop();
    const params = Object.fromEntries(url.searchParams);
    requests.push({ path, params, authorization: request.headers().authorization });
    if (path === 'channels') return route.fulfill({ json: { items: [{ snippet: { title: 'Test account' } }] } });
    if (path === 'playlists') {
      return route.fulfill({ json: params.pageToken ? {
        items: [{ id: 'list-b', snippet: { title: 'Playlist B' } }, { id: 'fail', snippet: { title: 'Unavailable' } },
          { id: 'slow', snippet: { title: 'Slow playlist' } }, { id: 'empty', snippet: { title: 'Empty playlist' } }],
      } : {
        items: [{ id: 'list-a', snippet: { title: 'Playlist A' } }], nextPageToken: 'catalog-next',
      } });
    }
    if (path === 'playlistItems') {
      if (params.playlistId === 'fail') return route.fulfill({ status: 503, json: { error: 'unavailable' } });
      if (params.playlistId === 'slow') await slowGate;
      const data = params.playlistId === 'list-a'
        ? params.pageToken
          ? { items: [item('item-a3', 'aaaaaaaaaaa', 'A again'), { id: 'unavailable', snippet: { title: 'Unavailable' } }] }
          : { items: [item('item-a1', 'aaaaaaaaaaa', 'First A'), item('item-a2', 'bbbbbbbbbbb', 'Second A')], nextPageToken: 'items-next' }
        : params.playlistId === 'empty' ? { items: [] }
          : params.playlistId === 'slow' && !params.pageToken
            ? { items: [item('item-slow', 'ccccccccccc', 'Slow video')], nextPageToken: 'slow-next' }
          : { items: [item('item-b1', 'ccccccccccc', 'First B')] };
      return route.fulfill({ json: data });
    }
    if (path === 'videos') return route.fulfill({ json: { items: [] } });
    return route.abort();
  });
  await page.goto(openFile ? new URL('../index.html', import.meta.url).href : `${origin}${initialPath}`);
  if (siteRoot && initialPath.startsWith('/?')) {
    await page.waitForURL((url) => url.pathname === '/eraudio/');
  }
  await page.waitForFunction(() => ytReady);
  return { page, requests, historyRequests, releaseSlow,
    setHistoryStateStatus: (status) => { historyStateStatus = status; } };
}

async function signIn(page) {
  await page.evaluate(() => {
    googleClientId = 'test.apps.googleusercontent.com';
    requestYouTubeLogin();
  });
  await page.waitForFunction(() => document.querySelectorAll('#playlist-select option').length === 6);
}

async function openVideo(page, videoId) {
  await page.getByRole('button', { name: 'Open a YouTube URL, video ID, or local audio file' }).click();
  await page.getByLabel('VIDEO URL OR ID').fill(videoId);
  await page.getByRole('button', { name: 'OPEN', exact: true }).click();
}

async function showVisualizerWithFloatingVideo(page) {
  await page.locator('#visualizer-play').scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelector('#video-window').classList.contains('video-floating'));
  await page.evaluate(() => {
    setVideoMode('small');
    positionFloatingVideo(0, 0);
  });
}

async function prepareScrubber(t, browserType) {
  const { page } = await setup(t, undefined, { browserType });
  await page.setViewportSize({ width: 1400, height: 1000 });
  await openVideo(page, 'aaaaaaaaaaa');
  await page.evaluate(() => {
    const panel = document.querySelector('.main-window');
    panel.style.width = '600px';
    panel.style.height = '600px';
    panel.style.marginLeft = '350px';
    ytPlayer.duration = 3600;
    ytPlayer.position = 1800;
    ytPlayer.state = YT.PlayerState.PAUSED;
    setVideoMode('large');
    positionFloatingVideo(0, 0);
  });
  const slider = page.locator('#scrubber');
  await page.waitForFunction(() => document.querySelector('#scrubber').value === '50');
  const bounds = await slider.boundingBox();
  return { page, slider, x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2,
    width: bounds.width - 16 };
}

for (const [name, browserType] of [['Chromium', chromium], ['Firefox', firefox]]) {
test(`ErAudio Playlist resizes its lists and remembers its height (${name})`, { timeout: 30000 }, async (t) => {
  const { page } = await setup(t, undefined, { browserType });
  await page.setViewportSize({ width: 1100, height: 900 });
  await openVideo(page, 'aaaaaaaaaaa');
  await page.evaluate(() => {
    ytPlayer.duration = 600;
    const chapters = Array.from({ length: 15 }, (_, index) => ({ start: index * 30, title: `Chapter ${index + 1}` }));
    playingTrack.markers = {
      chapters, timestamps: chapters, duration: 600,
    };
    renderMarkers();
  });
  await page.locator('#btn-pl').click();
  const panel = page.locator('#playlist-window');
  const handle = page.getByRole('button', { name: 'Resize ErAudio Playlist vertically' });
  const list = page.locator('#marker-list');
  const player = page.locator('.main-window');
  const height = () => panel.evaluate((element) => element.offsetHeight);
  const listHeight = () => list.evaluate((element) => element.clientHeight);
  const originalPlayerHeight = await player.evaluate((element) => element.offsetHeight);
  const originalHeight = await height();
  const originalListHeight = await listHeight();

  await handle.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  const grip = await handle.boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2 + 120, { steps: 6 });
  await page.mouse.up();
  assert.ok(await height() > originalHeight + 100, `panel: ${originalHeight} -> ${await height()}`);
  assert.ok(await listHeight() > originalListHeight + 100, `list: ${originalListHeight} -> ${await listHeight()}`);
  assert.equal(await player.evaluate((element) => element.offsetHeight), originalPlayerHeight);

  const expandedHeight = await height();
  await handle.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  const expandedGrip = await handle.boundingBox();
  await page.mouse.move(expandedGrip.x + expandedGrip.width / 2, expandedGrip.y + expandedGrip.height / 2);
  await page.mouse.down();
  await page.mouse.move(expandedGrip.x + expandedGrip.width / 2, expandedGrip.y + expandedGrip.height / 2 - 60, { steps: 4 });
  await page.mouse.up();
  assert.equal(await height(), expandedHeight - 60);
  await handle.press('ArrowUp');
  assert.equal(await height(), expandedHeight - 70);
  await handle.press('ArrowDown');
  assert.equal(await height(), expandedHeight - 60);
  await page.locator('#show-local-audio').click();
  assert.equal(await height(), expandedHeight - 60);
  assert.ok(await page.locator('#local-audio-list').evaluate((element) => element.clientHeight) > originalListHeight);
  await page.locator('#show-markers').click();

  for (let i = 0; i < 50; i++) await handle.press('ArrowUp');
  const compactHeight = await height();
  assert.ok(compactHeight < originalHeight);
  assert.equal(await list.evaluate((element) => element.scrollHeight > element.clientHeight), true);
  for (const selector of ['#show-markers', '#show-local-audio', '#marker-source-toggle', '#playlist-resize']) {
    const [bounds, child] = await Promise.all([panel.boundingBox(), page.locator(selector).boundingBox()]);
    assert.ok(child.y >= bounds.y && child.y + child.height <= bounds.y + bounds.height,
      `${selector}: panel ${JSON.stringify(bounds)}, control ${JSON.stringify(child)}`);
  }
  await page.locator('#show-local-audio').click();
  for (const selector of ['#show-markers', '#local-audio-list', '#local-audio-add', '#playlist-resize']) {
    const [bounds, child] = await Promise.all([panel.boundingBox(), page.locator(selector).boundingBox()]);
    assert.ok(child.y >= bounds.y && child.y + child.height <= bounds.y + bounds.height,
      `${selector}: panel ${JSON.stringify(bounds)}, control ${JSON.stringify(child)}`);
  }
  await page.locator('#show-markers').click();
  assert.equal(await height(), compactHeight);
  await page.reload();
  await page.locator('#btn-pl').click();
  assert.equal(await height(), compactHeight);
  await page.setViewportSize({ width: 360, height: 260 });
  await page.locator('#show-local-audio').click();
  for (const selector of ['#show-markers', '#local-audio-add', '#playlist-resize']) {
    const [bounds, child] = await Promise.all([panel.boundingBox(), page.locator(selector).boundingBox()]);
    assert.ok(child.y >= bounds.y && child.y + child.height <= bounds.y + bounds.height, selector);
  }
});
}

for (const [browserName, browserType] of [['Chromium', chromium], ['Firefox', firefox]]) {
  test(`playback scrubbing avoids percentage snapping and preserves keyboard seeking in ${browserName}`,
    { timeout: 60000 }, async (t) => {
      const { page, slider, x, y, width } = await prepareScrubber(t, browserType);
      await page.mouse.move(x, y);
      await page.mouse.down();
      assert.equal(Number(await slider.inputValue()), 50, 'grabbing the thumb must not jump');
      await page.mouse.move(x + 3, y);
      const target = Number(await slider.inputValue()) / 100 * 3600;
      assert.ok(Math.abs(target - (1800 + 3 / width * 3600)) < 0.001);
      assert.ok(Math.abs(target / 36 - Math.round(target / 36)) > 0.01, 'not a 1% step');
      await page.waitForTimeout(300);
      assert.equal(Number(await slider.inputValue()) / 100 * 3600, target, 'polling must not override a drag');
      assert.equal(await page.evaluate(() => playerEvents.filter(([type]) => type === 'seek').length), 0);
      await page.mouse.up();
      const seeks = await page.evaluate(() => playerEvents.filter(([type]) => type === 'seek'));
      assert.equal(seeks.length, 1);
      assert.ok(Math.abs(seeks[0][1] - target) < 0.001);
      assert.equal(await page.evaluate(() => ytPlayer.state), 2);
      assert.equal(await page.locator('#scrubber-preview').isHidden(), true);

      await slider.press('ArrowRight');
      assert.ok(Math.abs(await page.evaluate(() => ytPlayer.position) - target - 1) < 0.001);
      await slider.press('Shift+ArrowLeft');
      await slider.press('Control+ArrowRight');
      assert.ok(Math.abs(await page.evaluate(() => ytPlayer.position) - target - 1) < 0.001);
      await slider.press('End');
      assert.equal(await page.evaluate(() => ytPlayer.position), 3600);
      await slider.press('Home');
      assert.equal(await page.evaluate(() => ytPlayer.position), 0);

      await page.mouse.click(x + width * 0.123, y);
      assert.ok(Math.abs(await page.evaluate(() => ytPlayer.position) - 3600 * 0.623) < 3600 / width,
        'click target is accurate to one pointer pixel');
      assert.match(await slider.getAttribute('aria-valuetext'), /\d+:\d+\.\d{3}/);
    });

  for (const modifier of ['Shift', 'Control']) {
    test(`${modifier} precision scrubbing changes sensitivity without jumps in ${browserName}`,
      { timeout: 60000 }, async (t) => {
        const { page, slider, x, y, width } = await prepareScrubber(t, browserType);
        await page.evaluate(() => { ytPlayer.state = YT.PlayerState.PLAYING; });
        await page.keyboard.down(modifier);
        await page.mouse.move(x + 20, y);
        await page.mouse.down();
        assert.equal(Number(await slider.inputValue()), 50, 'modified click starts from current position');
        await page.mouse.move(x + 40, y);
        const first = Number(await slider.inputValue()) / 100 * 3600;
        assert.ok(Math.abs(first - (1800 + 20 / width * 3600 * 0.1)) < 0.001);
        await page.mouse.move(x + 40, y + 120);
        assert.equal(Number(await slider.inputValue()) / 100 * 3600, first, 'vertical-only movement is stable');
        assert.match(await page.locator('#scrubber-preview').textContent(), /40x finer/);
        await page.mouse.move(x + 60, y + 120);
        const fine = Number(await slider.inputValue()) / 100 * 3600;
        assert.ok(Math.abs(fine - first - 20 / width * 3600 * 0.025) < 0.001);
        await page.mouse.move(x + 60, y - 120);
        assert.equal(Number(await slider.inputValue()) / 100 * 3600, fine, 'above/below transition is stable');
        await page.keyboard.up(modifier);
        await page.mouse.move(x + 60, y);
        assert.equal(Number(await slider.inputValue()) / 100 * 3600, fine);
        await page.mouse.move(x + 70, y);
        const ordinary = Number(await slider.inputValue()) / 100 * 3600;
        assert.ok(Math.abs(ordinary - fine - 10 / width * 3600) < 0.001);
        await page.keyboard.down(modifier);
        await page.mouse.move(x + 70, y + 120);
        assert.equal(Number(await slider.inputValue()) / 100 * 3600, ordinary);
        await page.mouse.up();
        await page.keyboard.up(modifier);
        const seeks = await page.evaluate(() => playerEvents.filter(([type]) => type === 'seek'));
        assert.equal(seeks.length, 1);
        assert.ok(Math.abs(seeks[0][1] - ordinary) < 0.001);
        assert.equal(await page.evaluate(() => ytPlayer.state), 1, 'seeking preserves playing state');
      });
  }

  test(`playback drags cancel safely and clamp endpoints in ${browserName}`, { timeout: 60000 }, async (t) => {
    const { page, slider, x, y, width } = await prepareScrubber(t, browserType);
    for (const cancellation of ['Escape', 'pointercancel', 'lostpointercapture', 'blur', 'track-change']) {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 20, y);
      await page.evaluate(() => controls.scrubber.dispatchEvent(
        new PointerEvent('pointercancel', { pointerId: scrubberDrag.pointerId + 1 }),
      ));
      assert.equal(await page.evaluate(() => scrubbing), true, 'another pointer must not cancel this drag');
      if (cancellation === 'Escape') await page.keyboard.press('Escape');
      else await page.evaluate((type) => {
        if (type === 'blur') window.dispatchEvent(new Event('blur'));
        else if (type === 'track-change') playTrack(playingList, playingTrack);
        else controls.scrubber.dispatchEvent(new PointerEvent(type, { pointerId: scrubberDrag.pointerId }));
      }, cancellation);
      await page.mouse.up();
      assert.equal(await page.evaluate(() => scrubbing), false);
      assert.equal(await page.locator('#scrubber-preview').isHidden(), true);
      assert.equal(await page.evaluate(() => playerEvents.filter(([type]) => type === 'seek').length), 0);
      if (cancellation === 'track-change') await page.evaluate(() => {
        ytPlayer.position = 1800;
        ytPlayer.state = YT.PlayerState.PAUSED;
      });
      await page.waitForFunction(() => document.querySelector('#scrubber').value === '50');
    }
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + width, y);
    assert.equal(Number(await slider.inputValue()), 100);
    await page.mouse.move(x - width, y);
    assert.equal(Number(await slider.inputValue()), 0);
    await page.mouse.up();
    assert.equal(await page.evaluate(() => ytPlayer.position), 0);
  });
}

for (const [browserName, browserType] of [['Chromium', chromium], ['Firefox', firefox]]) {
  test(`visualizer sharing help keeps instructions compact and exposes capture errors in ${browserName}`, async (t) => {
    const { page } = await setup(t, () => {
      window.shareRequests = 0;
      Object.defineProperty(navigator, 'mediaDevices', { value: {
        setCaptureHandleConfig() {},
        async getDisplayMedia() {
          window.shareRequests++;
          throw new DOMException('Sharing canceled', 'NotAllowedError');
        },
      } });
    }, { browserType });
    const share = page.getByRole('button', { name: 'SHARE TAB AUDIO FOR VISUALIZER' });
    const help = page.locator('#live-level-help');
    const status = page.locator('#live-level-status');
    const details = page.locator('#live-level-details');
    assert.equal(await share.isEnabled(), true);
    assert.equal(await status.isHidden(), true);
    assert.equal(await details.isHidden(), true);
    assert.equal(await help.getAttribute('aria-expanded'), 'false');
    const shareBox = await share.boundingBox();
    const helpBox = await help.boundingBox();
    assert.ok(helpBox.x >= shareBox.x + shareBox.width && helpBox.x <= shareBox.x + shareBox.width + 12);
    assert.equal(helpBox.y, shareBox.y);
    const initialState = await page.evaluate(() => ytPlayer.getPlayerState());

    await help.focus();
    await page.keyboard.press('Enter');
    assert.equal(await help.getAttribute('aria-expanded'), 'true');
    assert.equal(await help.getAttribute('aria-label'), 'Hide visualizer audio sharing information');
    assert.match(await status.textContent(), /Choose this ErAudio tab and enable audio sharing/);
    assert.equal(await status.isVisible(), true);
    assert.match(await details.textContent(), /does not record or upload anything/);
    assert.equal(await details.isVisible(), true);
    await page.keyboard.press('Space');
    assert.equal(await help.getAttribute('aria-expanded'), 'false');
    assert.equal(await status.isHidden(), true);
    assert.equal(await details.isHidden(), true);
    assert.equal(await page.evaluate(() => window.shareRequests), 0);
    assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), initialState);

    await share.click();
    await page.waitForFunction(() => !document.querySelector('#live-level-share').disabled);
    assert.equal(await page.evaluate(() => window.shareRequests), 1);
    assert.equal(await help.getAttribute('aria-expanded'), 'true');
    assert.equal(await status.isVisible(), true);
    assert.match(await status.textContent(), /tab sharing was not allowed.*Playback still works/);
    await help.click();
    assert.equal(await status.isHidden(), true);
    assert.equal(await share.isEnabled(), true);
  });

  test(`Space controls playback and Shift taps BPM in ${browserName}`, { timeout: 20000 }, async (t) => {
    const { page } = await setup(t, undefined, { browserType });
    await page.getByRole('button', { name: 'Open a YouTube URL or video ID' }).click();
    const draft = page.getByLabel('VIDEO URL OR ID');
    await draft.fill('unfinished url');
    await page.getByRole('button', { name: 'CANCEL', exact: true }).focus();
    await page.keyboard.press('Space');
    assert.equal(await draft.inputValue(), 'unfinished url');
    assert.equal(await page.locator('#open-dialog').isVisible(), true);
    await page.getByRole('button', { name: 'CANCEL', exact: true }).click();
    await openVideo(page, 'aaaaaaaaaaa');
    await page.getByRole('button', { name: 'DJ', exact: true }).click();
    const start = new Date();
    await page.clock.install({ time: start });
    await page.clock.pauseAt(new Date(start.getTime() + 1000));

    const toggle = page.locator('#btn-vid');
    await toggle.focus();
    await page.keyboard.press('Space');
    assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 2);
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
    await page.keyboard.press('Space');
    assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
    await page.keyboard.down('Space');
    await page.keyboard.down('Space');
    await page.keyboard.up('Space');
    assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 2);
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false');

    const left = page.locator('#bpm-left');
    await left.focus();
    await page.keyboard.press('Space');
    assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
    assert.equal(await page.evaluate(() => bpmTaps.get('bpm-left').length), 0);
    await page.keyboard.press('Space');
    assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 2);
    const right = page.locator('#bpm-right');
    for (const button of [left, right, page.locator('#live-bpm')]) {
      await button.focus();
      await page.keyboard.press('Shift+Space');
    }
    assert.deepEqual(await page.evaluate(() => [
      bpmTaps.get('bpm-left').length, bpmTaps.get('bpm-right').length, bpmTaps.get('live-bpm').length,
    ]), [0, 0, 0]);
    assert.equal(await page.locator('#bpm-left-auto').isChecked(), true);
    assert.equal(await page.locator('#bpm-right-auto').isChecked(), true);
    assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 2);
    await page.locator('#volume').focus();
    await page.keyboard.press('Shift+Space');
    assert.equal(await page.evaluate(() => bpmTaps.get('live-bpm').length), 0);
    await toggle.focus();
    await page.evaluate(() => { bpmTaps.get('live-bpm').length = 0; });
    await page.keyboard.down('ShiftLeft');
    await page.keyboard.down('ShiftLeft');
    assert.equal(await page.evaluate(() => bpmTaps.get('live-bpm').length), 0);
    await page.clock.runFor(250);
    await page.keyboard.up('ShiftLeft');
    assert.equal(await page.evaluate(() => bpmTaps.get('live-bpm').length), 1);
    await page.clock.runFor(250);
    await page.keyboard.press('ShiftRight');
    assert.equal(await page.evaluate(() => bpmTaps.get('live-bpm').length), 2);
    assert.equal(await page.locator('#live-bpm').textContent(), '120 BPM');
    assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 2);

    await page.keyboard.press('s');
    assert.equal(await page.evaluate(() => bpmTaps.get('live-bpm').length), 2);
    const volume = page.locator('#volume');
    await volume.focus();
    await page.keyboard.press('ArrowDown');
    assert.equal(await volume.inputValue(), '99');
    await page.keyboard.press('Shift+ArrowDown');
    assert.equal(await page.evaluate(() => bpmTaps.get('live-bpm').length), 2);
    await page.keyboard.down('ShiftLeft');
    await page.mouse.click(10, 10);
    await page.keyboard.up('ShiftLeft');
    assert.equal(await page.evaluate(() => bpmTaps.get('live-bpm').length), 2);
    await page.mouse.down();
    await page.keyboard.press('ShiftRight');
    await page.mouse.up();
    assert.equal(await page.evaluate(() => bpmTaps.get('live-bpm').length), 2);
    await page.keyboard.down('Control');
    await page.keyboard.press('ShiftRight');
    await page.keyboard.up('Control');
    assert.equal(await page.evaluate(() => bpmTaps.get('live-bpm').length), 2);

    const checkbox = page.locator('#bpm-left-auto');
    await checkbox.focus();
    await page.keyboard.press('Space');
    assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
    assert.equal(await checkbox.isChecked(), true);
    await page.keyboard.press('Enter');
    assert.equal(await checkbox.isChecked(), false);
    assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);

    await left.press('Enter');
    await page.clock.runFor(500);
    await left.press('Enter');
    await right.press('Enter');
    await page.clock.runFor(750);
    await right.press('Enter');
    assert.equal(await left.locator('.pf-bpm-reading').textContent(), '120');
    assert.equal(await right.locator('.pf-bpm-reading').textContent(), '80');
    assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);

    const speed = await page.evaluate(() => currentSpeedRate());
    await page.locator('.pf-right [data-step-size="large"][data-step-dir="up"]').focus();
    await page.keyboard.down('Space');
    assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 2);
    assert.equal(await page.evaluate(() => currentSpeedRate()), speed);
    await page.keyboard.up('Space');
    await page.keyboard.press('Space');

    await page.getByRole('button', { name: 'Open a YouTube URL or video ID' }).click();
    const input = page.getByLabel('VIDEO URL OR ID');
    await input.fill('first');
    await input.press('Space');
    await input.press('Shift+Space');
    await input.press('ShiftLeft');
    await input.type('second');
    assert.equal(await input.inputValue(), 'first  second');
    const liveBpmTapCount = await page.evaluate(() => bpmTaps.get('live-bpm').length);
    await input.press('s');
    assert.equal(await input.inputValue(), 'first  seconds');
    assert.equal(await page.evaluate(() => bpmTaps.get('live-bpm').length), liveBpmTapCount);
    assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 2);
    assert.equal(await page.locator('#live-bpm').textContent(), '80 BPM');
  });
}

test('main BPM readout measures pointer and keyboard taps without changing playback or DJ counters', async (t) => {
  const { page } = await setup(t);
  await openVideo(page, 'aaaaaaaaaaa');
  const clockStart = new Date();
  await page.clock.install({ time: clockStart });
  await page.clock.pauseAt(new Date(clockStart.getTime() + 1000));
  const mainBpm = page.getByRole('button', { name: /Tap to measure BPM/ });
  const djReadings = await page.locator('[data-bpm]').allTextContents();
  assert.equal(await mainBpm.textContent(), '-- BPM');
  assert.equal(await mainBpm.evaluate((button) => getComputedStyle(button, '::before').content), '"TAP ·"');
  assert.equal(await mainBpm.evaluate((button) => getComputedStyle(button).borderTopWidth), '1px');
  assert.match(await mainBpm.getAttribute('title'), /press either Shift key/);

  await mainBpm.click();
  await page.clock.runFor(500);
  await mainBpm.click();
  assert.equal(await mainBpm.textContent(), '120 BPM');
  assert.match(await mainBpm.getAttribute('title'), /press either Shift key/);
  await page.clock.runFor(2999);
  assert.equal(await mainBpm.textContent(), '120 BPM');
  await page.clock.runFor(1);
  assert.equal(await mainBpm.textContent(), '-- BPM');

  await mainBpm.click();
  assert.equal(await mainBpm.textContent(), '-- BPM');
  await page.clock.runFor(600);
  await mainBpm.press('ShiftLeft');
  assert.equal(await mainBpm.textContent(), '100 BPM');
  await page.clock.runFor(900);
  await mainBpm.press('Enter');
  assert.equal(await mainBpm.textContent(), '80 BPM');
  assert.deepEqual(await page.locator('[data-bpm]').allTextContents(), djReadings);
  assert.equal(await page.locator('#bpm-left-auto').isChecked(), true);
  assert.equal(await page.locator('#bpm-right-auto').isChecked(), true);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  assert.equal(await page.evaluate(() => ytPlayer.getPlaybackRate()), 1);

  await page.evaluate(() => {
    resetLiveTempo();
    playerIsPlaying = true;
    liveTempo.update(0, new Float32Array(3));
  });
  await mainBpm.click();
  assert.equal(await mainBpm.textContent(), '-- BPM');
  for (let tap = 1; tap < 4; tap++) {
    await page.clock.runFor(500);
    await mainBpm.click();
    if (tap === 2) assert.equal(await page.evaluate(() => liveTempo.tempoHint), null);
  }
  assert.equal(await mainBpm.textContent(), '120 BPM');
  assert.equal(await page.evaluate(() => liveTempo.tempoHint?.bpm), 120);
  await page.evaluate(() => showLiveTempo(135));
  assert.equal(await mainBpm.textContent(), '120 BPM');
  await page.clock.runFor(3000);
  assert.equal(await mainBpm.textContent(), '135 BPM');

  await page.evaluate(() => showLiveTempo(null));
  await mainBpm.click();
  await page.clock.runFor(500);
  await mainBpm.click();
  await page.evaluate(() => {
    ytPlayer.pauseVideo();
    onPlayerStateChange({ data: YT.PlayerState.PAUSED });
  });
  assert.equal(await mainBpm.textContent(), '-- BPM');
  await mainBpm.click();
  assert.equal(await mainBpm.textContent(), '-- BPM');
  await page.clock.runFor(750);
  await mainBpm.click();
  assert.equal(await mainBpm.textContent(), '80 BPM');
  await page.evaluate(() => seekPlayback(20));
  assert.equal(await mainBpm.textContent(), '-- BPM');
  await mainBpm.click();
  assert.equal(await mainBpm.textContent(), '-- BPM');

  await page.getByRole('button', { name: 'DJ', exact: true }).click();
  await page.locator('[data-pf="AC"]').click();
  await mainBpm.click();
  assert.equal(await mainBpm.textContent(), '-- BPM');
  assert.deepEqual(await page.locator('[data-bpm]').allTextContents(), djReadings);
  assert.equal(await page.locator('#bpm-left-auto').isChecked(), true);
  assert.equal(await page.locator('#bpm-right-auto').isChecked(), true);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 2);
  assert.equal(await page.evaluate(() => ytPlayer.getPlaybackRate()), 1);
});

async function checkSustainedTaps(t, browserType) {
  const { page } = await setup(t, undefined, { browserType });
  await openVideo(page, 'aaaaaaaaaaa');
  await page.getByRole('button', { name: 'DJ', exact: true }).click();
  const clockStart = new Date();
  await page.clock.install({ time: clockStart });
  await page.clock.pauseAt(new Date(clockStart.getTime() + 1000));
  await page.evaluate(() => {
    onPlayerStateChange({ data: YT.PlayerState.PLAYING });
    window.tempoSampleTime = performance.now() - 10000;
    window.feedTempo = () => {
      let bpm;
      while (window.tempoSampleTime <= performance.now()) {
        const period = 60000 / 160;
        const phase = ((window.tempoSampleTime + period - 100) % period + period) % period;
        const level = Math.max(0, 1 - Math.abs(phase - 44) / 44);
        bpm = liveTempo.update(window.tempoSampleTime, Float32Array.of(level, level * 0.6, level * 0.3));
        window.tempoSampleTime += 20;
      }
      if (bpm !== undefined) showLiveTempo(bpm, liveTempo.tempoSource);
    };
    window.feedTempo();
  });
  const mainBpm = page.locator('#live-bpm');
  const autoBpm = page.locator('#bpm-right .pf-bpm-reading');
  assert.equal(await autoBpm.textContent(), '160');
  for (let tap = 0; tap <= 20; tap++) {
    if (tap) await page.clock.runFor(500);
    await page.evaluate(() => window.feedTempo());
    await mainBpm.click();
    if (tap === 3) {
      await page.clock.runFor(20);
      await page.evaluate(() => window.feedTempo());
      const early = Number(await autoBpm.textContent());
      assert.ok(early > 120 && early < 160, `early guided BPM: ${early}`);
      assert.equal(await page.evaluate(() => liveTempo.beatHint.playback.bpm), 120);
    }
  }
  await page.clock.runFor(20);
  await page.evaluate(() => window.feedTempo());
  assert.equal(await autoBpm.textContent(), '120');
  assert.equal(await page.evaluate(() => liveTempo.tempoHint.strength), 1);
  await page.clock.runFor(3000);
  await page.evaluate(() => window.feedTempo());
  assert.equal(await mainBpm.textContent(), '120 BPM');
  assert.match(await mainBpm.getAttribute('title'), /tap-guided/i);
  assert.equal(await page.locator('#beat-light').getAttribute('data-confidence'), 'uncertain');

  const expiresAt = await page.evaluate(() => liveTempo.tempoHint.expiresAt);
  await page.evaluate(() => ytPlayer.setPlaybackRate(1.25));
  await page.waitForFunction(() => liveTempo.tempoHint?.bpm === 150);
  await page.clock.runFor(40);
  await page.evaluate(() => {
    const now = performance.now();
    liveTempo.update(now - 20, new Float32Array(3));
    const bpm = liveTempo.update(now, new Float32Array(3));
    showLiveTempo(bpm, liveTempo.tempoSource);
  });
  assert.equal(await mainBpm.textContent(), '150 BPM');
  assert.match(await mainBpm.getAttribute('title'), /audio is unconfirmed/i);
  assert.equal(await page.evaluate(() => liveTempo.beatHint.bpm), 150);
  assert.equal(await page.evaluate(() => liveTempo.tempoHint.expiresAt), expiresAt);
  await page.evaluate(() => onPlayerStateChange({ data: YT.PlayerState.PAUSED }));
  assert.equal(await page.evaluate(() => liveTempo.tempoHint), null);
  assert.equal(await mainBpm.textContent(), '-- BPM');
}

for (const [name, browserType] of [['Chromium', chromium], ['Firefox', firefox]]) {
  test(`sustained taps guide the displayed BPM and follow playback speed changes (${name})`, { timeout: 30000 },
    (t) => checkSustainedTaps(t, browserType));
}

test('a new steady tap sequence excludes earlier uneven taps', async (t) => {
  const { page } = await setup(t);
  await openVideo(page, 'aaaaaaaaaaa');
  const clockStart = new Date();
  await page.clock.install({ time: clockStart });
  await page.clock.pauseAt(new Date(clockStart.getTime() + 1000));
  await page.evaluate(() => onPlayerStateChange({ data: YT.PlayerState.PLAYING }));
  const bpm = page.locator('#live-bpm');
  await bpm.click();
  for (const delay of [1000, 1000, 500, 500, 500]) {
    await page.clock.runFor(delay);
    await bpm.click();
  }
  assert.equal(await page.evaluate(() => liveTempo.tempoHint.bpm), 120);
  assert.equal(await page.evaluate(() => liveTempo.beatHint.bpm), 120);
  await page.clock.runFor(2600);
  await bpm.click();
  await page.clock.runFor(750);
  await bpm.click();
  assert.equal(await bpm.textContent(), '80 BPM');
  const light = page.locator('#beat-light');
  await page.evaluate(() => renderBeatLight(bpmTaps.get('live-bpm').at(-1)));
  assert.equal(await light.evaluate((element) => element.classList.contains('lit')), true);
  assert.equal(await light.getAttribute('data-confidence'), 'uncertain');
  await page.evaluate(() => renderBeatLight(bpmTaps.get('live-bpm').at(-1) + 500));
  assert.equal(await light.evaluate((element) => element.classList.contains('lit')), false);
});

test('DJ taps continue to guide the beat when both counters are manual', async (t) => {
  const { page } = await setup(t);
  await openVideo(page, 'aaaaaaaaaaa');
  await page.getByRole('button', { name: 'DJ', exact: true }).click();
  const clockStart = new Date();
  await page.clock.install({ time: clockStart });
  await page.clock.pauseAt(new Date(clockStart.getTime() + 1000));
  await page.evaluate(() => onPlayerStateChange({ data: YT.PlayerState.PLAYING }));
  await page.locator('#bpm-right').click();
  const left = page.locator('#bpm-left');
  await left.click();
  for (let tap = 0; tap < 3; tap++) {
    await page.clock.runFor(500);
    await left.click();
  }
  assert.equal(await page.locator('#bpm-left-auto').isChecked(), false);
  assert.equal(await page.locator('#bpm-right-auto').isChecked(), false);
  assert.equal(await page.evaluate(() => liveTempo.tempoHint.bpm), 120);
  assert.equal(await page.evaluate(() => liveTempo.beatHint.bpm), 120);
  const light = page.locator('#beat-light');
  await page.clock.runFor(500);
  assert.equal(await light.getAttribute('data-confidence'), 'uncertain');
  assert.equal(await light.evaluate((element) => element.classList.contains('lit')), true);
});

test('beat light follows steady taps, shows uncertainty, and resets without changing playback', async (t) => {
  const { page } = await setup(t);
  await openVideo(page, 'aaaaaaaaaaa');
  await page.getByRole('button', { name: 'DJ', exact: true }).click();
  const clockStart = new Date();
  await page.clock.install({ time: clockStart });
  await page.clock.pauseAt(new Date(clockStart.getTime() + 1000));
  await page.evaluate(() => {
    onPlayerStateChange({ data: YT.PlayerState.PLAYING });
    showLiveTempo(135);
    useManualBpm(document.querySelector('#bpm-left'), 90);
  });
  const light = page.locator('#beat-light');
  const bpm = page.locator('#live-bpm');
  const djButtons = page.locator('[data-bpm]');
  const djLit = () => djButtons.evaluateAll((buttons) => buttons.map((button) => button.classList.contains('beat-lit')));
  const readings = await djButtons.allTextContents();
  assert.deepEqual(readings, ['90MANUAL', '135AUTO']);
  assert.equal(await light.getAttribute('aria-pressed'), 'true');
  for (let tap = 0; tap < 4; tap++) {
    if (tap) await page.clock.runFor(500);
    await bpm.click();
  }
  assert.equal(await light.getAttribute('data-confidence'), 'uncertain');
  assert.match(await light.getAttribute('aria-label'), /unconfirmed and may drift/);
  assert.equal(await light.evaluate((element) => element.classList.contains('lit')), true);
  assert.deepEqual(await djLit(), [true, true]);
  await page.clock.runFor(200);
  assert.equal(await light.evaluate((element) => element.classList.contains('lit')), false);
  assert.deepEqual(await djLit(), [false, false]);
  await page.clock.runFor(300);
  assert.equal(await light.evaluate((element) => element.classList.contains('lit')), true);
  assert.deepEqual(await djLit(), [true, true]);
  assert.deepEqual(await djButtons.allTextContents(), readings);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  assert.equal(await page.evaluate(() => ytPlayer.getPlaybackRate()), 1);

  await page.evaluate(() => {
    const now = performance.now();
    const phase = liveTempo.beatHint.phase;
    for (let time = now - 10000; time <= now; time += 20) {
      const position = ((time - phase) % 500 + 500) % 500;
      const level = Math.max(0, 1 - Math.abs(position - 44) / 44);
      liveTempo.update(time, Float32Array.of(level, level * 0.6, level * 0.3));
    }
  });
  await page.clock.runFor(20);
  assert.equal(await light.getAttribute('data-confidence'), 'estimated');
  assert.match(await light.getAttribute('aria-label'), /estimated beat timing/);

  await light.click();
  assert.equal(await light.getAttribute('aria-pressed'), 'false');
  assert.equal(await light.evaluate((element) => element.classList.contains('lit')), false);
  assert.deepEqual(await djLit(), [false, false]);
  await light.click();
  assert.equal(await light.getAttribute('aria-pressed'), 'true');
  await page.evaluate(() => seekPlayback(20));
  assert.equal(await light.getAttribute('data-confidence'), 'uncertain');
  assert.equal(await page.evaluate(() => liveTempo.beatHint), null);
  await page.evaluate(() => {
    liveTempo.setBeatTapHint(120, performance.now());
    onPlayerStateChange({ data: YT.PlayerState.PAUSED });
  });
  assert.equal(await light.getAttribute('data-confidence'), 'none');
  assert.deepEqual(await djLit(), [false, false]);
  assert.equal(await page.evaluate(() => liveTempo.beatHint), null);
});

test('beat light keeps its tempo through pauses and speed changes until the track changes', async (t) => {
  const { page } = await setup(t);
  await openVideo(page, 'aaaaaaaaaaa');
  await page.clock.install();
  await page.evaluate(() => onPlayerStateChange({ data: YT.PlayerState.PLAYING }));
  const light = page.locator('#beat-light');
  assert.equal(await light.getAttribute('data-confidence'), 'none');

  await page.evaluate(() => {
    const now = performance.now();
    liveTempo.bpm = 120;
    liveTempo.audioBeat = { bpm: 120, phase: now, confirmedAt: now };
    renderBeatLight(now);
    liveTempo.bpm = null;
  });
  await page.clock.runFor(500);
  assert.equal(await light.getAttribute('data-confidence'), 'uncertain');
  assert.equal(await light.locator('.beat-uncertain').evaluate((element) => getComputedStyle(element).visibility), 'visible');
  assert.equal(await light.evaluate((element) => element.classList.contains('lit')), true);
  await page.clock.runFor(200);
  assert.equal(await light.evaluate((element) => element.classList.contains('lit')), false);
  await page.clock.runFor(300);
  assert.equal(await light.evaluate((element) => element.classList.contains('lit')), true);
  assert.equal(await page.locator('#live-bpm').textContent(), '-- BPM');

  await page.evaluate(() => onPlayerStateChange({ data: YT.PlayerState.BUFFERING }));
  assert.equal(await light.getAttribute('data-confidence'), 'none');
  await page.evaluate(() => onPlayerStateChange({ data: YT.PlayerState.PLAYING }));
  assert.equal(await light.getAttribute('data-confidence'), 'uncertain');

  await page.evaluate(() => onPlayerStateChange({ data: YT.PlayerState.PAUSED }));
  assert.equal(await light.getAttribute('data-confidence'), 'none');
  assert.equal(await light.evaluate((element) => element.classList.contains('lit')), false);
  await page.evaluate(() => onPlayerStateChange({ data: YT.PlayerState.PLAYING }));
  assert.equal(await light.getAttribute('data-confidence'), 'uncertain');

  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  assert.equal(await light.getAttribute('data-confidence'), 'uncertain');

  await page.evaluate(() => ytPlayer.setPlaybackRate(1.5));
  await page.clock.runFor(20);
  assert.equal(await page.evaluate(() => liveTempo.lastBeat.bpm), 180);
  assert.equal(await light.getAttribute('data-confidence'), 'uncertain');

  await page.evaluate(() => {
    resetTransportDisplay();
    onPlayerStateChange({ data: YT.PlayerState.PLAYING });
  });
  await page.clock.runFor(1000);
  assert.equal(await light.getAttribute('data-confidence'), 'none');

  const bpm = page.locator('#live-bpm');
  await bpm.click();
  await page.clock.runFor(500);
  await bpm.click();
  assert.equal(await light.getAttribute('data-confidence'), 'uncertain');
  assert.equal(await light.evaluate((element) => element.classList.contains('lit')), true);
});

test('beat light defaults on with reduced motion and saves an explicit preference', async (t) => {
  const { page } = await setup(t, undefined, { reducedMotion: 'reduce' });
  const light = page.locator('#beat-light');
  assert.equal(await light.getAttribute('aria-pressed'), 'true');
  await light.click();
  assert.equal(await light.getAttribute('aria-pressed'), 'false');
  await page.reload();
  assert.equal(await light.getAttribute('aria-pressed'), 'false');
  await light.click();
  await page.reload();
  assert.equal(await light.getAttribute('aria-pressed'), 'true');
});

test('beat light uses orange for bar endings and red for phrase endings', async (t) => {
  const { page } = await setup(t);
  await openVideo(page, 'aaaaaaaaaaa');
  const light = page.locator('#beat-light');
  const lamp = light.locator('.beat-lamp');
  const colors = await page.evaluate(() => {
    onPlayerStateChange({ data: YT.PlayerState.PLAYING });
    const now = performance.now();
    liveTempo.beatHint = null;
    liveTempo.bpm = 120;
    liveTempo.audioBeat = { bpm: 120, phase: now, confirmedAt: now };
    const colors = [];
    for (const [phase, phrasePhase] of [[now - 500, null], [now - 1500, null], [now - 1500, now - 7500]]) {
      liveTempo.structure = { bpm: 120, phase, phrasePhase };
      renderBeatLight(now);
      colors.push([
        beatLight.dataset.boundary,
        getComputedStyle(beatLight.querySelector('.beat-lamp')).backgroundColor,
        ...[...document.querySelectorAll('[data-bpm]')].map((button) => getComputedStyle(button).backgroundColor),
      ]);
    }
    return colors;
  });
  assert.deepEqual(colors, [
    ['beat', 'rgb(255, 231, 122)', 'rgb(255, 231, 122)', 'rgb(255, 231, 122)'],
    ['bar', 'rgb(255, 146, 43)', 'rgb(255, 146, 43)', 'rgb(255, 146, 43)'],
    ['phrase', 'rgb(255, 59, 50)', 'rgb(255, 59, 50)', 'rgb(255, 59, 50)'],
  ]);
  assert.equal(await lamp.isVisible(), true);
  await page.evaluate(() => onPlayerStateChange({ data: YT.PlayerState.PAUSED }));
  assert.equal(await light.evaluate((element) => element.classList.contains('lit')), false);
  assert.equal(await light.getAttribute('data-boundary'), 'beat');
});

function comment(id, text, likes, author = 'Listener') {
  return { snippet: { topLevelComment: { id, snippet: { textDisplay: text, likeCount: likes, authorDisplayName: author } } } };
}

async function setupCommentTest(t) {
  return setup(t, () => {
    localStorage.setItem('eraudio:youtube-credentials', JSON.stringify({ googleClientId: '', youtubeApiKey: 'test-key' }));
  });
}

test('comment fallback selects and attributes a plausible sampled tracklist without saving it to history', async (t) => {
  const { page } = await setupCommentTest(t);
  let commentRequests = 0;
  await page.route('**/youtube/v3/videos?*', (route) => route.fulfill({ json: {
    items: [{ snippet: { description: 'No tracklist here' }, contentDetails: { duration: 'PT5M' } }],
  } }));
  await page.route('**/youtube/v3/commentThreads?*', (route) => {
    commentRequests++;
    const url = new URL(route.request().url());
    assert.equal(url.searchParams.get('maxResults'), '50');
    assert.equal(url.searchParams.get('order'), 'relevance');
    assert.equal(url.searchParams.get('textFormat'), 'plainText');
    return route.fulfill({ json: { items: [
      comment('popular-moment', '0:20 Amazing transition!', 1000),
      comment('less-popular', '0:00 Track A\n0:30 Track B\n1:00 Track C', 2),
      comment('selected', '0:00 Artist - First\n0:30 <img src=x> - Second\n1:00 Artist - Third\n7:00 Out of range', 20, 'DJ <test>'),
      comment('duplicate', '0:00 First\n0:00 Second\n0:30 Third', 200),
      comment('questions', '0:00 what song?\n0:30 what song?\n1:00 what song?', 300),
      ...Array.from({ length: 45 }, (_, index) => comment(`filler-${index}`, 'No timestamps', 0)),
      comment('beyond-sample', '0:00 One\n0:30 Two\n1:00 Three', 10000),
    ] } });
  });
  await page.getByRole('button', { name: 'PL', exact: true }).click();
  await openVideo(page, 'aaaaaaaaaaa');
  await page.waitForFunction(() => document.querySelector('#marker-info').textContent.includes('POSSIBLE COMMENT TRACKLIST'));
  assert.equal(commentRequests, 1);
  assert.deepEqual(await page.locator('#marker-list button').allTextContents(),
    ['1. [00:00] Artist - First', '2. [00:30] <img src=x> - Second', '3. [01:00] Artist - Third']);
  assert.equal(await page.locator('#marker-list img').count(), 0);
  assert.match(await page.locator('#marker-comment-source').textContent(), /DJ <test> \(20 likes\)/);
  assert.equal(await page.locator('#marker-comment-source a').getAttribute('href'),
    'https://www.youtube.com/watch?v=aaaaaaaaaaa&lc=selected');
  assert.deepEqual(await page.evaluate(() => trackHistoryMeta(playingTrack).timestamps), []);
  await page.locator('#marker-list button').nth(1).dblclick();
  assert.deepEqual((await page.evaluate(() => window.playerEvents)).at(-1), ['seek', 30]);
  await page.locator('#marker-source-toggle').click();
  assert.equal(await page.locator('#marker-comment-source').isHidden(), true);
});

test('description timestamps bypass comment lookup and comment failures are explained', async (t) => {
  const { page } = await setupCommentTest(t);
  let commentRequests = 0;
  await page.route('**/youtube/v3/videos?*', (route) => {
    const id = new URL(route.request().url()).searchParams.get('id');
    if (id === 'ccccccccccc') return route.fulfill({ status: 503 });
    return route.fulfill({ json: { items: [{ snippet: { description: id === 'aaaaaaaaaaa' ? '0:10 Description marker' : 'No timestamps' },
      contentDetails: { duration: 'PT5M' } }] } });
  });
  await page.route('**/youtube/v3/commentThreads?*', (route) => {
    commentRequests++;
    return route.fulfill({ status: 403, json: { error: { errors: [{ reason: 'commentsDisabled' }] } } });
  });
  await page.getByRole('button', { name: 'PL', exact: true }).click();
  await openVideo(page, 'aaaaaaaaaaa');
  await page.waitForFunction(() => document.querySelector('#marker-list').textContent.includes('Description marker'));
  assert.equal(commentRequests, 0);
  await openVideo(page, 'bbbbbbbbbbb');
  await page.waitForFunction(() => document.querySelector('#marker-list').textContent.includes('comments are disabled'));
  assert.equal(commentRequests, 1);
  assert.equal(await page.locator('#event-notice').isVisible(), false);
  await openVideo(page, 'ccccccccccc');
  await page.waitForFunction(() => document.querySelector('#marker-info').textContent === 'ERROR');
  assert.equal(commentRequests, 1);
  assert.match(await page.locator('#event-status').textContent(), /Could not load chapters/);
});

test('chapter lookup errors belong only to the current video', async (t) => {
  const { page } = await setupCommentTest(t);
  let release;
  let failFirstVideo = true;
  const gate = new Promise((resolve) => { release = resolve; });
  t.after(() => release());
  await page.route('**/youtube/v3/videos?*', async (route) => {
    const id = new URL(route.request().url()).searchParams.get('id');
    if (id === 'ccccccccccc') await gate;
    if ((id === 'aaaaaaaaaaa' && failFirstVideo) || id === 'ccccccccccc') {
      return route.fulfill({ status: 503 });
    }
    return route.fulfill({ json: {
      items: [{ snippet: { description: '' }, contentDetails: { duration: 'PT5M' } }],
    } });
  });
  await page.route('**/youtube/v3/commentThreads?*', (route) => route.fulfill({ json: { items: [] } }));
  await page.getByRole('button', { name: 'PL', exact: true }).click();

  await openVideo(page, 'aaaaaaaaaaa');
  await page.waitForFunction(() => document.querySelector('#marker-info').textContent === 'ERROR');
  assert.match(await page.locator('#event-status').textContent(), /Could not load chapters/);
  await page.evaluate(() => announceEvent({ type: 'error', name: 'Playback was blocked.' }));
  await openVideo(page, 'bbbbbbbbbbb');
  await page.waitForFunction(() => document.querySelector('#marker-info').textContent === 'NONE FOUND');
  assert.equal(await page.locator('#event-status').textContent(), 'Playback was blocked.');
  assert.match(await page.locator('#marker-list').textContent(), /No timestamps/);

  await page.locator('#event-dismiss').click();
  await openVideo(page, 'ccccccccccc');
  await page.waitForFunction(() => playingTrack?.markersLoading);
  await openVideo(page, 'ddddddddddd');
  await page.waitForFunction(() => document.querySelector('#marker-info').textContent === 'NONE FOUND');
  release();
  await page.waitForFunction(() => !favoriteLists[0].tracks.find((track) => track.videoId === 'ccccccccccc').markersLoading);
  assert.equal(await page.locator('#event-notice').isHidden(), true);

  await openVideo(page, 'aaaaaaaaaaa');
  await page.waitForFunction(() => document.querySelector('#marker-info').textContent === 'ERROR');
  failFirstVideo = false;
  await openVideo(page, 'aaaaaaaaaaa');
  await page.waitForFunction(() => document.querySelector('#marker-info').textContent === 'NONE FOUND');
  assert.equal(await page.locator('#event-notice').isHidden(), true);
});

test('comment fallback handles no candidates, retryable failures and late responses', async (t) => {
  const { page } = await setupCommentTest(t);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  t.after(() => release());
  let attempts = 0;
  await page.route('**/youtube/v3/videos?*', (route) => route.fulfill({ json: {
    items: [{ snippet: { description: 'Nothing here' }, contentDetails: { duration: 'PT5M' } }],
  } }));
  await page.route('**/youtube/v3/commentThreads?*', async (route) => {
    const id = new URL(route.request().url()).searchParams.get('videoId');
    if (id === 'aaaaaaaaaaa') {
      await gate;
      return route.fulfill({ json: { items: [comment('late', '0:00 One\n0:30 Two\n1:00 Three', 10)] } });
    }
    if (id === 'bbbbbbbbbbb' && ++attempts === 1) return route.fulfill({ status: 503, json: { error: {} } });
    return route.fulfill({ json: { items: [comment('moment', '0:12 Great!', 9)] } });
  });
  await page.getByRole('button', { name: 'PL', exact: true }).click();
  await openVideo(page, 'aaaaaaaaaaa');
  await page.waitForFunction(() => playingTrack?.markersLoading);
  await openVideo(page, 'bbbbbbbbbbb');
  await page.waitForFunction(() => document.querySelector('#marker-info').textContent === 'COMMENTS UNAVAILABLE');
  release();
  await page.waitForTimeout(100);
  assert.equal(await page.locator('#marker-list').textContent(), 'No timestamps found in Description. Could not check Comments.');
  assert.equal(await page.locator('#event-notice').isVisible(), false);
  await openVideo(page, 'bbbbbbbbbbb');
  await page.waitForFunction(() => document.querySelector('#marker-list').textContent.includes('no timestamps') ||
    document.querySelector('#marker-list').textContent.includes('No timestamps in the description or plausible'));
  assert.equal(attempts, 2);
  assert.equal(await page.locator('#marker-comment-source').isHidden(), true);
});

test('comment results are discarded if the API key changes while loading', async (t) => {
  const { page } = await setupCommentTest(t);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  t.after(() => release());
  await page.route('**/youtube/v3/videos?*', (route) => route.fulfill({ json: {
    items: [{ snippet: { description: 'No timestamps' }, contentDetails: { duration: 'PT5M' } }],
  } }));
  let requested = false;
  await page.route('**/youtube/v3/commentThreads?*', async (route) => {
    requested = true;
    await gate;
    return route.fulfill({ json: { items: [comment('stale', '0:00 One\n0:30 Two\n1:00 Three', 10)] } });
  });
  await page.getByRole('button', { name: 'PL', exact: true }).click();
  await openVideo(page, 'aaaaaaaaaaa');
  while (!requested) await page.waitForTimeout(20);
  await page.evaluate(() => { youtubeApiKey = ''; });
  release();
  await page.waitForFunction(() => !playingTrack.markersLoading);
  assert.equal(await page.evaluate(() => Boolean(playingTrack.markers)), false);
  assert.equal(await page.locator('#marker-comment-source').isHidden(), true);
  assert.equal(await page.locator('#marker-info').textContent(), 'SETUP REQUIRED');
});

test('comment-derived results expire and are refreshed without persisting old entries', async (t) => {
  const { page } = await setupCommentTest(t);
  let requests = 0;
  await page.route('**/youtube/v3/videos?*', (route) => route.fulfill({ json: {
    items: [{ snippet: { description: 'No timestamps' }, contentDetails: { duration: 'PT5M' } }],
  } }));
  await page.route('**/youtube/v3/commentThreads?*', (route) => {
    requests++;
    return route.fulfill({ json: requests === 1
      ? { items: [comment('old', '0:00 One\n0:30 Two\n1:00 Three', 5)] } : {} });
  });
  await page.evaluate(() => {
    const original = window.setTimeout;
    window.setTimeout = (callback, delay, ...args) => {
      if (delay === 30 * 60 * 1000) {
        window.expireComment = callback;
        return 0;
      }
      return original(callback, delay, ...args);
    };
  });
  await page.getByRole('button', { name: 'PL', exact: true }).click();
  await openVideo(page, 'aaaaaaaaaaa');
  await page.waitForFunction(() => document.querySelector('#marker-info').textContent.includes('POSSIBLE COMMENT TRACKLIST'));
  await page.evaluate(() => window.expireComment());
  await page.waitForFunction(() => document.querySelector('#marker-list').textContent.includes('No timestamps in the description or plausible'));
  assert.equal(requests, 2);
  assert.equal(await page.locator('#marker-comment-source').isHidden(), true);
  assert.deepEqual(await page.evaluate(() => trackHistoryMeta(playingTrack).timestamps), []);
});

async function checkPitchforkSpeed(t, browserType) {
  const { page } = await setup(t, null, { browserType });
  await page.getByRole('button', { name: 'DJ', exact: true }).click();
  const slider = page.locator('#speed-slider');
  const marker = page.locator('#speed-marker-value');
  const actual = page.locator('#speed-actual');
  assert.match(await actual.textContent(), /unavailable/);
  await openVideo(page, 'lkII03srb3U');
  await page.waitForFunction(() => document.querySelector('#speed-actual').textContent.includes('1.0000x'));

  await slider.fill('12000');
  assert.equal(await marker.textContent(), '20.00%');
  assert.equal(await page.locator('#val-speed').textContent(), '20.00%');
  assert.match(await slider.getAttribute('aria-valuetext'), /Requested 20.00%/);
  assert.match(await actual.textContent(), /0.00% \(1.0000x\)/);
  await slider.fill('18000');
  await page.waitForFunction(() => document.querySelector('#speed-actual').textContent.includes('1.2500x'));
  assert.equal(await marker.textContent(), '30.00%');
  await slider.fill('30000');
  await page.waitForFunction(() => document.querySelector('#speed-actual').textContent.includes('1.5000x'));
  assert.equal(await marker.textContent(), '50.00%');
  const bounds = await page.evaluate(() => {
    const row = document.querySelector('.pf-slider-row').getBoundingClientRect();
    const label = document.querySelector('#speed-marker-value').getBoundingClientRect();
    return { rowLeft: row.left, rowRight: row.right, labelLeft: label.left, labelRight: label.right };
  });
  assert.ok(bounds.labelLeft >= bounds.rowLeft && bounds.labelRight <= bounds.rowRight);

  await page.evaluate(() => {
    ytPlayer.availableRates = [0.5, 1, 1.25, 2];
    ytPlayer.rate = 1.25;
    playerOptions.events.onPlaybackRateChange({ data: 1.25 });
  });
  assert.match(await actual.textContent(), /25.00% \(1.2500x\)/);
  assert.equal(await marker.textContent(), '50.00%');
  await slider.fill('29999');
  assert.match(await actual.textContent(), /25.00% \(1.2500x\)/);
  await page.evaluate(() => {
    ytPlayer.rate = 1;
    playerOptions.events.onPlaybackRateChange({ data: 1 });
  });
  assert.match(await actual.textContent(), /0.00% \(1.0000x\)/);

  await openVideo(page, 'mmmmmmmmmmm');
  await page.waitForFunction(() => document.querySelector('#speed-actual').textContent.includes('1.0000x'));
  await page.evaluate(() => playerOptions.events.onError({ data: 150 }));
  await page.waitForTimeout(300);
  assert.match(await actual.textContent(), /video could not be played/);
}

test('Pitchfork distinguishes requested and actual speed in Chromium', { timeout: 20000 },
  (t) => checkPitchforkSpeed(t, chromium));
test('Pitchfork distinguishes requested and actual speed in Firefox', { timeout: 20000 },
  (t) => checkPitchforkSpeed(t, firefox));

test('playback reports player identity errors and blocked automatic playback', async (t) => {
  const { page } = await setup(t);
  await openVideo(page, 'aaaaaaaaaaa');
  await page.evaluate(() => playerOptions.events.onError({ data: 153 }));
  const warning = page.locator('#playback-warning');
  assert.equal(await warning.isVisible(), true);
  assert.match(await warning.textContent(), /could not identify this player.*153/i);
  await page.evaluate(() => playerOptions.events.onAutoplayBlocked());
  assert.match(await warning.textContent(), /blocked.*press play/i);
  await page.evaluate(() => playerOptions.events.onStateChange({ data: YT.PlayerState.PLAYING }));
  assert.equal(await warning.isHidden(), true);
});

test('a player identity error from a local file explains how to run ErAudio', async (t) => {
  const { page } = await setup(t, null, { openFile: true });
  await openVideo(page, 'aaaaaaaaaaa');
  await page.evaluate(() => playerOptions.events.onError({ data: 153 }));
  const warning = page.locator('#playback-warning');
  assert.equal(await warning.isVisible(), true);
  assert.match(await warning.textContent(), /153.*directly as a file.*local web server/i);
  assert.match(await page.locator('#event-status').innerText(), /153.*directly as a file.*local web server/i);
  await page.evaluate(() => playerOptions.events.onError({ data: 150 }));
  assert.match(await warning.textContent(), /private or not embeddable/i);
});

async function checkProportionalSpeedSteps(t, browserType) {
  const { permanent, temporary } = JSON.parse(await readFile(new URL('../ErAudio.json', import.meta.url), 'utf8'));
  const { page } = await setup(t, undefined, { browserType, speedConfig: { permanent, temporary } });
  await page.getByRole('button', { name: 'DJ', exact: true }).click();
  await page.evaluate(() => stepConfigReady);
  await page.evaluate(() => {
    window.speedRequests = [];
    const setPlaybackRate = ytPlayer.setPlaybackRate.bind(ytPlayer);
    ytPlayer.setPlaybackRate = (rate) => {
      window.speedRequests.push(rate);
      setPlaybackRate(rate);
    };
  });
  const button = (side, direction, size = 'large') => page.locator(`.pf-${side} [data-step-size="${size}"][data-step-dir="${direction}"]`);
  const leftUp = button('left', 'up');
  const leftDown = button('left', 'down');
  const rightUp = button('right', 'up');
  const rightDown = button('right', 'down');
  const cases = [
    ['left', 'large', 'up', '5.95', 1.0595],
    ['left', 'large', 'down', '5.61', 0.9439],
    ['left', 'small', 'up', '1.98333', 1.0198333],
    ['left', 'small', 'down', '1.87', 0.9813],
    ['right', 'large', 'up', '1.4875', 1.014875],
    ['right', 'large', 'down', '1.4025', 0.985975],
    ['right', 'small', 'up', '0.49583', 1.0049583],
    ['right', 'small', 'down', '0.4675', 0.995325],
  ];
  for (const [side, size, direction, expected, rate] of cases) {
    const step = button(side, direction, size);
    assert.equal(await step.getAttribute('data-step-value'), expected);
    await page.locator('#speed-slider').fill('0');
    if (side === 'left') {
      await step.click();
    } else {
      await step.focus();
      await page.keyboard.down('Enter');
    }
    await page.waitForFunction((requested) => currentSpeedRate() === requested, rate);
    assert.equal(await page.evaluate(() => window.speedRequests.at(-1)), rate);
    assert.equal(await page.locator('#val-speed').textContent(), `${direction === 'down' ? '-' : ''}${expected}%`);
    if (side === 'right') {
      await page.keyboard.up('Enter');
      assert.equal(await page.evaluate(() => currentSpeedRate()), 1);
    }
  }
  for (const side of ['left', 'right']) {
    for (const direction of ['up', 'down']) {
      const large = Number(await button(side, direction).getAttribute('data-step-value'));
      const small = Number(await button(side, direction, 'small').getAttribute('data-step-value'));
      assert.ok(Math.abs(small - large / 3) < 0.0000051, `${side} ${direction} single step is one-third`);
    }
  }
  for (const [direction, expected] of [['up', 1.0595], ['down', 0.9439]]) {
    await page.locator('#speed-slider').fill('0');
    for (let count = 0; count < 3; count++) await button('left', direction, 'small').click();
    assert.ok(Math.abs(await page.evaluate(() => currentSpeedRate()) - expected) <= 0.00000011);
  }
  await page.locator('#speed-slider').fill('0');
  await button('left', 'up', 'small').click();
  await page.locator('#speed-slider').press('ArrowUp');
  assert.equal(await page.evaluate(() => currentSpeedRate()), 1.0199333);
  assert.equal(await page.locator('#val-speed').textContent(), '1.99333%');
  await page.locator('#speed-slider').fill('0');
  await leftUp.click();
  assert.equal(await page.locator('#val-speed').textContent(), '5.95%');
  await page.locator('#speed-slider').fill('0');
  await leftDown.click();
  assert.equal(await page.locator('#val-speed').textContent(), '-5.61%');
  await page.locator('#speed-slider').fill('0');
  await rightUp.focus();
  await page.keyboard.down('Enter');
  await page.waitForFunction(() => document.querySelector('#val-speed').textContent === '1.4875%');
  await page.keyboard.up('Enter');
  assert.equal(await page.locator('#val-speed').textContent(), '0.00%');
  await rightDown.focus();
  await page.keyboard.down('Enter');
  await page.waitForFunction(() => document.querySelector('#val-speed').textContent === '-1.4025%');
  await page.keyboard.up('Enter');
  assert.equal(await page.locator('#val-speed').textContent(), '0.00%');

  await page.evaluate(() => {
    window.speedStepEvents = [];
    document.addEventListener('eraudio:control', (event) => {
      if (event.detail.type === 'speed-step') window.speedStepEvents.push(event.detail);
    });
  });
  await leftDown.click({ button: 'right' });
  const editor = page.getByRole('spinbutton', { name: 'Edit permanent large down speed step in percentage points' });
  await editor.fill('4.25');
  await editor.press('Enter');
  assert.equal(await leftDown.getAttribute('data-step-value'), '4.25');
  assert.equal(await leftUp.getAttribute('data-step-value'), '5.95');
  assert.equal(await rightDown.getAttribute('data-step-value'), '1.4025');
  assert.deepEqual(await page.evaluate(() => window.speedStepEvents), [
    { type: 'speed-step', name: 'permanent large', value: 4.25, direction: 'down' },
  ]);
  const leftSmallUp = page.locator('.pf-left [data-step-size="small"][data-step-dir="up"]');
  const leftSmallDown = page.locator('.pf-left [data-step-size="small"][data-step-dir="down"]');
  await leftSmallUp.click({ button: 'right' });
  const smallEditor = page.getByRole('spinbutton', { name: 'Edit permanent small up speed step in percentage points' });
  await smallEditor.fill('0.02');
  await smallEditor.press('Enter');
  assert.equal(await leftSmallUp.getAttribute('data-step-value'), '0.02');
  assert.equal(await leftSmallDown.getAttribute('data-step-value'), '1.87');
  assert.deepEqual((await page.evaluate(() => window.speedStepEvents)).at(-1),
    { type: 'speed-step', name: 'permanent small', value: 0.02, direction: 'up' });
  await page.reload();
  await page.evaluate(() => stepConfigReady);
  assert.equal(await leftDown.getAttribute('data-step-value'), '4.25');
  assert.equal(await leftUp.getAttribute('data-step-value'), '5.95');
  assert.equal(await leftSmallUp.getAttribute('data-step-value'), '0.02');
  assert.equal(await leftSmallDown.getAttribute('data-step-value'), '1.87');
}

test('speed steps use independent proportional defaults in Chromium', { timeout: 20000 },
  (t) => checkProportionalSpeedSteps(t, chromium));
test('speed steps use independent proportional defaults in Firefox', { timeout: 20000 },
  (t) => checkProportionalSpeedSteps(t, firefox));

async function checkSpeedStepReset(t, browserType) {
  const { page } = await setup(t, () => {
    if (localStorage.getItem('eraudio:speed-steps') === null) {
      localStorage.setItem('eraudio:speed-steps', JSON.stringify({
        permanent: { large: 8, small: 0.3 }, temporary: { large: 9, small: 0.4 },
      }));
    }
  }, { browserType });
  await page.getByRole('button', { name: 'DJ', exact: true }).click();
  await page.evaluate(() => stepConfigReady);
  const leftUp = page.locator('.pf-left [data-step-size="large"][data-step-dir="up"]');
  const leftDown = page.locator('.pf-left [data-step-size="large"][data-step-dir="down"]');
  const rightUp = page.locator('.pf-right [data-step-size="large"][data-step-dir="up"]');
  const rightDown = page.locator('.pf-right [data-step-size="large"][data-step-dir="down"]');
  const leftSmallUp = page.locator('.pf-left [data-step-size="small"][data-step-dir="up"]');
  const leftSmallDown = page.locator('.pf-left [data-step-size="small"][data-step-dir="down"]');
  const rightSmallUp = page.locator('.pf-right [data-step-size="small"][data-step-dir="up"]');
  const rightSmallDown = page.locator('.pf-right [data-step-size="small"][data-step-dir="down"]');
  await leftUp.click();
  const speed = await page.locator('#val-speed').textContent();
  await leftDown.click({ button: 'right' });
  const downEditor = page.getByRole('spinbutton', { name: 'Edit permanent large down speed step in percentage points' });
  await downEditor.fill('4.25');
  const downReset = page.getByRole('button', { name: 'Reset permanent large down speed step to 5.61 percentage points' });
  assert.equal(await downReset.getAttribute('title'), 'Reset permanent large down speed step to 5.61 percentage points');
  await downReset.click();
  assert.equal(await leftDown.getAttribute('data-step-value'), '5.61');
  assert.equal(await leftUp.getAttribute('data-step-value'), '8');
  assert.equal(await rightDown.getAttribute('data-step-value'), '9');
  assert.equal(await page.locator('#val-speed').textContent(), speed);

  await rightUp.click({ button: 'right' });
  const upEditor = page.getByRole('spinbutton', { name: 'Edit temporary large up speed step in percentage points' });
  await upEditor.press('Tab');
  const upReset = page.getByRole('button', { name: 'Reset temporary large up speed step to 1.4875 percentage points' });
  assert.equal(await upReset.evaluate((element) => element === document.activeElement), true);
  await upReset.press('Enter');
  assert.equal(await rightUp.getAttribute('data-step-value'), '1.4875');
  assert.equal(await rightDown.getAttribute('data-step-value'), '9');
  assert.equal(await page.locator('#val-speed').textContent(), speed);

  await rightDown.click({ button: 'right' });
  const rightDownEditor = page.getByRole('spinbutton', { name: 'Edit temporary large down speed step in percentage points' });
  await rightDownEditor.fill('3');
  await page.evaluate(() => {
    window.originalStorageSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = () => { throw new Error('Storage unavailable'); };
  });
  const rightDownReset = page.getByRole('button', { name: 'Reset temporary large down speed step to 1.4025 percentage points' });
  await rightDownReset.click();
  assert.equal(await page.locator('#step-message').textContent(), 'Could not save speed steps in browser storage. No step was changed.');
  assert.equal(await rightDownEditor.inputValue(), '3');
  await page.evaluate(() => { Storage.prototype.setItem = window.originalStorageSetItem; });
  await rightDownReset.press('Escape');
  assert.equal(await rightDown.getAttribute('data-step-value'), '9');

  await leftSmallUp.click({ button: 'right' });
  await page.getByRole('button', { name: 'Reset permanent small up speed step to 1.98333 percentage points' }).click();
  assert.equal(await leftSmallUp.getAttribute('data-step-value'), '1.98333');
  assert.equal(await leftSmallDown.getAttribute('data-step-value'), '0.3');
  await rightSmallDown.click({ button: 'right' });
  await page.getByRole('button', { name: 'Reset temporary small down speed step to 0.4675 percentage points' }).click();
  assert.equal(await rightSmallDown.getAttribute('data-step-value'), '0.4675');
  assert.equal(await rightSmallUp.getAttribute('data-step-value'), '0.4');
  await page.reload();
  await page.evaluate(() => stepConfigReady);
  assert.equal(await leftDown.getAttribute('data-step-value'), '5.61');
  assert.equal(await leftUp.getAttribute('data-step-value'), '8');
  assert.equal(await rightUp.getAttribute('data-step-value'), '1.4875');
  assert.equal(await rightDown.getAttribute('data-step-value'), '9');
  assert.equal(await leftSmallUp.getAttribute('data-step-value'), '1.98333');
  assert.equal(await leftSmallDown.getAttribute('data-step-value'), '0.3');
  assert.equal(await rightSmallDown.getAttribute('data-step-value'), '0.4675');
  assert.equal(await rightSmallUp.getAttribute('data-step-value'), '0.4');
}

test('speed step reset preserves other settings in Chromium', { timeout: 20000 },
  (t) => checkSpeedStepReset(t, chromium));
test('speed step reset preserves other settings in Firefox', { timeout: 20000 },
  (t) => checkSpeedStepReset(t, firefox));

test('legacy speed steps remain in effect independently after editing', async (t) => {
  const { page } = await setup(t, () => {
    if (localStorage.getItem('eraudio:speed-steps') === null) {
      localStorage.setItem('eraudio:speed-steps', JSON.stringify({
        permanent: { large: 3.5, small: 0.4, smallUp: 0.6 }, temporary: { large: 7 },
      }));
    }
  }, { speedConfig: { permanent: { large: 2, small: 0.8, smallDown: 1.2 }, temporary: { large: 6 } } });
  await page.getByRole('button', { name: 'DJ', exact: true }).click();
  await page.evaluate(() => stepConfigReady);
  const leftUp = page.locator('.pf-left [data-step-size="large"][data-step-dir="up"]');
  const leftDown = page.locator('.pf-left [data-step-size="large"][data-step-dir="down"]');
  const rightDown = page.locator('.pf-right [data-step-size="large"][data-step-dir="down"]');
  const leftSmallUp = page.locator('.pf-left [data-step-size="small"][data-step-dir="up"]');
  const leftSmallDown = page.locator('.pf-left [data-step-size="small"][data-step-dir="down"]');
  assert.equal(await leftUp.getAttribute('data-step-value'), '3.5');
  assert.equal(await leftDown.getAttribute('data-step-value'), '3.5');
  assert.equal(await rightDown.getAttribute('data-step-value'), '7');
  assert.equal(await leftSmallUp.getAttribute('data-step-value'), '0.6');
  assert.equal(await leftSmallDown.getAttribute('data-step-value'), '0.4');
  await page.evaluate(() => {
    const overrides = JSON.parse(localStorage.getItem('eraudio:speed-steps'));
    delete overrides.temporary;
    localStorage.setItem('eraudio:speed-steps', JSON.stringify(overrides));
    window.dispatchEvent(new StorageEvent('storage', { key: 'eraudio:speed-steps' }));
  });
  await page.waitForFunction(() => document.querySelector('.pf-right [data-step-size="large"][data-step-dir="down"]').dataset.stepValue === '6');
  await leftUp.click({ button: 'right' });
  const editor = page.getByRole('spinbutton', { name: 'Edit permanent large up speed step in percentage points' });
  await editor.fill('4');
  await editor.press('Enter');
  assert.equal(await leftUp.getAttribute('data-step-value'), '4');
  assert.equal(await leftDown.getAttribute('data-step-value'), '3.5');
  assert.equal(await rightDown.getAttribute('data-step-value'), '6');
  await page.reload();
  await page.evaluate(() => stepConfigReady);
  assert.equal(await leftUp.getAttribute('data-step-value'), '4');
  assert.equal(await leftDown.getAttribute('data-step-value'), '3.5');
  assert.equal(await rightDown.getAttribute('data-step-value'), '6');
  await page.getByRole('button', { name: 'DJ', exact: true }).click();
  await leftDown.click({ button: 'right' });
  await page.getByRole('button', { name: 'Reset permanent large down speed step to 2 percentage points' }).click();
  assert.equal(await leftDown.getAttribute('data-step-value'), '2');
  assert.equal(await leftUp.getAttribute('data-step-value'), '4');
  await leftSmallDown.click({ button: 'right' });
  await page.getByRole('button', { name: 'Reset permanent small down speed step to 1.2 percentage points' }).click();
  assert.equal(await leftSmallDown.getAttribute('data-step-value'), '1.2');
  assert.equal(await leftSmallUp.getAttribute('data-step-value'), '0.6');
  await page.reload();
  await page.evaluate(() => stepConfigReady);
  assert.equal(await leftDown.getAttribute('data-step-value'), '2');
  assert.equal(await leftUp.getAttribute('data-step-value'), '4');
  assert.equal(await leftSmallDown.getAttribute('data-step-value'), '1.2');
  assert.equal(await leftSmallUp.getAttribute('data-step-value'), '0.6');
});

async function checkTemporarySpeedMarker(t, browserType) {
  const { page } = await setup(t, () => {
    localStorage.setItem('eraudio:speed-steps', JSON.stringify({ temporary: { large: 20 } }));
  }, { browserType });
  await page.getByRole('button', { name: 'DJ', exact: true }).click();
  const slider = page.locator('#speed-slider');
  const baseThumb = page.locator('.pf-speed-base-thumb');
  const temporaryThumb = page.locator('.pf-speed-temporary-thumb');
  const button = page.locator('.pf-right [data-step-size="large"][data-step-dir="up"]');
  await page.evaluate(() => stepConfigReady);
  assert.equal(await page.locator('.pf-left [data-step-size="large"][data-step-dir="down"]').getAttribute('data-step-value'), '5.61');
  assert.equal(await page.locator('.pf-left [data-step-size="small"][data-step-dir="up"]').getAttribute('data-step-value'), '1.98333');
  assert.equal(await page.locator('.pf-right [data-step-size="small"][data-step-dir="up"]').getAttribute('data-step-value'), '0.49583');
  assert.equal(await page.locator('.pf-left [data-step-size="small"][data-step-dir="down"]').getAttribute('data-step-value'), '1.87');
  assert.equal(await page.locator('.pf-right [data-step-size="small"][data-step-dir="down"]').getAttribute('data-step-value'), '0.4675');
  await openVideo(page, 'lkII03srb3U');
  await page.evaluate(() => {
    window.speedRequests = [];
    const setPlaybackRate = ytPlayer.setPlaybackRate.bind(ytPlayer);
    ytPlayer.setPlaybackRate = (rate) => {
      window.speedRequests.push(rate);
      setPlaybackRate(rate);
    };
  });
  await slider.fill('12000');
  assert.equal(await baseThumb.isHidden(), true);
  const sliderBounds = await slider.boundingBox();

  await button.hover();
  await page.mouse.down();
  await page.waitForFunction(() => document.querySelector('#val-speed').textContent === '40.00%');
  assert.equal(await slider.inputValue(), '24000');
  assert.equal(await slider.getAttribute('aria-valuetext'), 'Requested 40.00% (1.4000x), temporary while held');
  assert.equal(await baseThumb.isVisible(), true);
  assert.equal(await temporaryThumb.isVisible(), true);
  assert.equal(await slider.evaluate((element) => element.classList.contains('is-temporary')), true);
  const baseBounds = await baseThumb.boundingBox();
  const temporaryBounds = await temporaryThumb.boundingBox();
  assert.ok(Math.abs((baseBounds.x + baseBounds.width / 2) - (sliderBounds.x + 5 + (sliderBounds.width - 10) * 0.7)) < 2);
  assert.ok(Math.abs((temporaryBounds.x + temporaryBounds.width / 2) - (sliderBounds.x + 5 + (sliderBounds.width - 10) * 0.9)) < 2);
  assert.equal(await temporaryThumb.evaluate((element) => getComputedStyle(element).opacity), '0.5');
  assert.equal(await page.locator('#speed-marker-value').evaluate((element) =>
    getComputedStyle(element, '::before').content), '"TEMP "');
  await page.mouse.up();
  assert.equal(await slider.inputValue(), '12000');
  assert.deepEqual((await page.evaluate(() => window.speedRequests)).slice(-2), [1.4, 1.2]);
  assert.equal(await baseThumb.isHidden(), true);
  assert.equal(await temporaryThumb.isHidden(), true);
  assert.equal(await slider.evaluate((element) => element.classList.contains('is-temporary')), false);
  assert.equal(await slider.getAttribute('aria-valuetext'), 'Requested 20.00% (1.2000x)');

  await button.focus();
  await page.keyboard.down('Enter');
  await page.waitForFunction(() => document.querySelector('#val-speed').textContent === '40.00%');
  assert.equal(await baseThumb.isVisible(), true);
  await page.keyboard.up('Enter');
  assert.equal(await slider.inputValue(), '12000');
  assert.equal(await baseThumb.isHidden(), true);

  await button.focus();
  await page.keyboard.down('Enter');
  await page.waitForFunction(() => document.querySelector('#val-speed').textContent === '40.00%');
  await slider.focus();
  assert.equal(await slider.inputValue(), '12000');
  assert.equal(await temporaryThumb.isHidden(), true);
  await page.keyboard.up('Enter');

  await page.locator('[data-pf="="]').focus();
  await page.keyboard.down('Enter');
  assert.equal(await slider.inputValue(), '0');
  assert.equal(await baseThumb.isHidden(), true);
  await page.keyboard.up('Enter');
  assert.equal(await slider.inputValue(), '12000');

  await slider.fill('30000');
  await button.focus();
  await page.keyboard.down('Enter');
  await page.waitForFunction(() => document.querySelector('#speed-slider').classList.contains('is-temporary'));
  assert.equal(await slider.inputValue(), '30000');
  assert.equal(await temporaryThumb.isVisible(), true);
  const labelBounds = await page.locator('#speed-marker-value').boundingBox();
  const rowBounds = await page.locator('.pf-slider-row').boundingBox();
  assert.ok(labelBounds.x >= rowBounds.x && labelBounds.x + labelBounds.width <= rowBounds.x + rowBounds.width);
  await page.keyboard.up('Enter');
  assert.equal(await temporaryThumb.isHidden(), true);
}

test('temporary speed steps retain a solid baseline and show a translucent marker in Chromium', { timeout: 20000 },
  (t) => checkTemporarySpeedMarker(t, chromium));
test('temporary speed steps retain a solid baseline and show a translucent marker in Firefox', { timeout: 20000 },
  (t) => checkTemporarySpeedMarker(t, firefox));

test('nudging preserves selected saved locations and M+ saves a new position', async (t) => {
  const { page } = await setup(t);
  await openVideo(page, 'aaaaaaaaaaa');
  await page.evaluate(() => {
    ytPlayer.duration = 90;
    ytPlayer.position = 30;
    const changeState = (state) => {
      if (ytPlayer.state === state) return;
      ytPlayer.state = state;
      queueMicrotask(() => playerOptions.events.onStateChange({ data: state }));
    };
    ytPlayer.playVideo = () => changeState(YT.PlayerState.PLAYING);
    ytPlayer.pauseVideo = () => changeState(YT.PlayerState.PAUSED);
  });
  await page.getByRole('button', { name: 'DJ', exact: true }).click();
  await page.locator('[data-pf="M+"]').click();
  const marker = page.locator('#saved-locations [data-saved-location="0"]');
  await marker.click();
  const originalMarkerPosition = await marker.evaluate((element) => element.style.left);
  await page.evaluate(() => { ytPlayer.position = 45; });

  const step = 60 / 130 / 16;
  for (const [direction, expected] of [['Next N', 45 + step], ['Next N', 45 + 2 * step], ['Previous N', 45 + step]]) {
    await page.locator(`[data-pf="${direction}"]`).click();
    await page.waitForFunction(() => !nudgePreview && nudgeMessage.textContent.startsWith('Requested '));
    assert.ok(Math.abs((await page.evaluate(() => ytPlayer.getCurrentTime())) - expected) < 1e-9);
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('eraudio:saved-locations'))),
      { aaaaaaaaaaa: [30] });
    assert.equal(await marker.evaluate((element) => element.style.left), originalMarkerPosition);
    assert.deepEqual(await page.evaluate(() => selectedLocation), { videoId: 'aaaaaaaaaaa', index: 0, position: 30 });
  }

  await page.locator('[data-pf="M+"]').click();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('eraudio:saved-locations')).aaaaaaaaaaa);
  assert.equal(saved[0], 30);
  assert.equal(saved.length, 2);
  assert.ok(Math.abs(saved[1] - (45 + step)) < 1e-9);

  await page.locator('[data-pf="Next N"]').click();
  await page.evaluate(() => playerOptions.events.onAutoplayBlocked());
  assert.match(await page.locator('#nudge-message').textContent(), /blocked the nudge preview/);
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('eraudio:saved-locations')).aaaaaaaaaaa), saved);
  await page.reload();
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('eraudio:saved-locations')).aaaaaaaaaaa), saved);
});

for (const [name, browserType] of [['Chromium', chromium], ['Firefox', firefox]]) {
test(`cue-point clicks play or wait at the selected time according to autoplay (${name})`, async (t) => {
  const { page } = await setup(t, undefined, { browserType });
  await page.setViewportSize({ width: 1400, height: 1000 });
  await openVideo(page, 'aaaaaaaaaaa');
  await page.getByRole('button', { name: 'DJ', exact: true }).click();
  await page.evaluate(() => { ytPlayer.duration = 180; });
  for (const position of [10.25, 50.125, 75.5]) {
    await page.evaluate((value) => { ytPlayer.position = value; }, position);
    await page.locator('[data-pf="M+"]').click();
  }
  await page.evaluate(() => {
    setSpeedRate(1.25);
    applyControl('speed', currentSpeedRate());
    ytPlayer.pauseVideo = function () {
      this.state = YT.PlayerState.PAUSED;
      queueMicrotask(() => playerOptions.events.onStateChange({ data: this.state }));
    };
    ytPlayer.seekTo = function (position) {
      this.position = position;
      if (this.state !== YT.PlayerState.PAUSED) this.state = YT.PlayerState.PLAYING;
      window.playerEvents.push(['seek', position]);
    };
    ytPlayer.cueVideoById = function (video) {
      this.videoId = video.videoId;
      this.cuedPosition = video.startSeconds;
      this.position = 0;
      this.rate = 1;
      this.state = YT.PlayerState.CUED;
      window.playerEvents.push(['cue', video]);
      queueMicrotask(() => playerOptions.events.onStateChange({ data: YT.PlayerState.CUED }));
    };
    ytPlayer.playVideo = function () {
      if (this.state === YT.PlayerState.CUED) this.position = this.cuedPosition;
      this.state = YT.PlayerState.PLAYING;
      queueMicrotask(() => playerOptions.events.onStateChange({ data: YT.PlayerState.PLAYING }));
    };
    ytPlayer.pauseVideo();
  });
  const state = () => page.evaluate(() => [ytPlayer.getPlayerState(), ytPlayer.position]);
  const play = page.locator('.transport-btn.play');
  const bar = page.locator('#saved-locations [data-saved-location="0"]');
  await bar.click();
  assert.deepEqual(await state(), [1, 10.25]);
  assert.equal(await page.locator('#time-display').textContent(), '00:10');

  await play.click({ button: 'right' });
  assert.deepEqual(await state(), [1, 10.25], 'changing the setting does not itself pause');
  await page.waitForFunction(() => listeningHistory.available);
  await page.evaluate(() => {
    listeningHistory.endSession();
    const now = Date.now();
    listeningHistory.update({ videoId: 'aaaaaaaaaaa', position: 4.25, playing: true, now: now - 6000 });
    listeningHistory.update({ videoId: 'aaaaaaaaaaa', position: 10.25, playing: true, now });
  });
  await page.locator('#toggle-locations').click();
  const secondLocation = page.locator('#locations-list [data-location-index="1"]');
  await secondLocation.click();
  assert.deepEqual(await state(), [5, 0], 'the YouTube player remains cued rather than starting');
  await page.waitForTimeout(550);
  assert.equal(await page.locator('#time-display').textContent(), '00:50');
  assert.equal(await page.locator('#scrubber').getAttribute('aria-valuetext'), '00:50.125');
  assert.equal(await page.evaluate(() => ytPlayer.rate), 1.25, 'cueing restores the requested playback speed');
  assert.deepEqual(await page.evaluate(() => [listeningHistory.last?.start, listeningHistory.last?.end]), [4.25, 10.25]);
  await page.locator('[data-pf="M+"]').click();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('eraudio:saved-locations')).aaaaaaaaaaa.at(-1)), 50.125);

  await secondLocation.press('F2');
  await page.locator('#location-time').fill('00:55.125');
  await page.locator('#location-editor button[type="submit"]').click();
  assert.deepEqual(await state(), [5, 0], 'editing a cued location does not start playback');
  assert.equal(await page.locator('#time-display').textContent(), '00:55');
  await page.locator('#btn-pl').click();
  await page.locator('#marker-source-toggle').click();
  await page.getByRole('button', { name: 'Next track' }).click({ button: 'right' });
  await page.getByRole('menuitemradio', { name: 'CURRENT PL' }).click();
  await page.getByRole('button', { name: 'Next PL item' }).click();
  assert.equal(await page.locator('#time-display').textContent(), '01:15');
  assert.deepEqual(await state(), [5, 0], 'PL navigation preserves the cued state and uses the selected time');
  await page.locator('#marker-list [data-user-location="0"]').click();
  await page.locator('#marker-list [data-user-location="2"]').click();
  await page.waitForTimeout(300);
  assert.deepEqual(await state(), [5, 0]);
  assert.equal(await page.locator('#time-display').textContent(), '01:15');
  await page.keyboard.press('Space');
  assert.deepEqual(await state(), [1, 75.5]);

  await bar.click();
  assert.deepEqual(await state(), [5, 0], 'selecting a cue while playing stops playback when autoplay is off');
  assert.equal(await page.locator('#time-display').textContent(), '00:10');
  await play.click();
  assert.deepEqual(await state(), [1, 10.25], 'Play starts at the selected cue');
  await bar.click();
  await play.click({ button: 'right' });
  await page.locator('#marker-list [data-user-location="1"]').click();
  assert.deepEqual(await state(), [1, 55.125], 'selecting a cue starts playback when autoplay is on');
  await play.click({ button: 'right' });
  await page.locator('#marker-list [data-user-location="2"]').click();
  await page.evaluate(() => {
    window.confirm = () => true;
    window.ErAudioDesktop = {
      playbackState() {},
      appVersion: async () => '2.20.1',
      installUpdate: async () => {
        window.testInstallerCalled = true;
        return new Promise(() => {});
      },
    };
    void prepareDesktopUpdate('2.21.1');
  });
  await page.waitForFunction(() => window.testInstallerCalled === true
    || document.querySelector('#playback-warning').textContent.includes('update failed'), null, { timeout: 8000 });
  assert.equal(await page.evaluate(() => window.testInstallerCalled), true,
    await page.locator('#playback-warning').textContent());
  assert.equal(await page.evaluate(async () => {
    const marker = JSON.parse(localStorage.getItem('eraudio:desktop-update'));
    return (await listeningHistory.loadUpdateCheckpoint(marker.target)).playback.position;
  }), 75.5, 'a desktop update preserves the selected cue instead of the player temporary zero');
});
}

test('saved locations copy ErAudio and YouTube links from the bar, list, and PL without seeking', async (t) => {
  const { page } = await setup(t);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
  await openVideo(page, 'aaaaaaaaaaa');
  await page.getByRole('button', { name: 'DJ', exact: true }).click();
  await page.evaluate(() => {
    ytPlayer.duration = 90;
    ytPlayer.position = 18.375;
  });
  await page.locator('[data-pf="M+"]').click();
  await page.evaluate(() => { ytPlayer.position = 48.123456789; });
  await page.locator('[data-pf="M+"]').click();
  await page.evaluate(() => { ytPlayer.position = 0; });
  await page.locator('[data-pf="M+"]').click();
  await page.evaluate(() => { ytPlayer.position = 1e-7; });
  await page.locator('[data-pf="M+"]').click();
  await page.evaluate(() => { ytPlayer.position = 70; });

  const linkItem = page.getByRole('menuitem', { name: 'COPY ERAUDIO LINK', exact: true });
  const youtubeItem = page.getByRole('menuitem', { name: 'COPY YOUTUBE LINK', exact: true });
  const bar = page.locator('#saved-locations [data-saved-location="0"]');
  await bar.click({ button: 'right' });
  await linkItem.click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'https://eraudio.ericangleton.com/aaaaaaaaaaa?t=18.375s&autoplay=1');
  assert.equal(await page.evaluate(() => ytPlayer.position), 70);
  assert.equal(await page.evaluate(() => selectedLocation), null);
  await bar.click({ button: 'right' });
  await youtubeItem.click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'https://www.youtube.com/watch?v=aaaaaaaaaaa&t=18s');
  assert.equal(await page.evaluate(() => ytPlayer.position), 70);

  await page.locator('#toggle-locations').click();
  const location = page.locator('#locations-list [data-location-index="1"]');
  await location.focus();
  await page.keyboard.press('Shift+F10');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()),
    'https://eraudio.ericangleton.com/aaaaaaaaaaa?t=48.123456789s&autoplay=1');
  assert.equal(await page.evaluate(() => ytPlayer.position), 70);
  assert.equal(await page.evaluate(() => selectedLocation), null);
  await location.focus();
  await page.keyboard.press('Shift+F10');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'https://www.youtube.com/watch?v=aaaaaaaaaaa&t=48s');

  await page.locator('#btn-pl').click();
  await page.locator('#marker-source-toggle').click();
  const plLocation = page.locator('#marker-list [data-user-location="1"]');
  await plLocation.click({ button: 'right' });
  await linkItem.click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()),
    'https://eraudio.ericangleton.com/aaaaaaaaaaa?t=48.123456789s&autoplay=1');
  assert.equal(await page.evaluate(() => ytPlayer.position), 70);
  await plLocation.click({ button: 'right' });
  await youtubeItem.click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'https://www.youtube.com/watch?v=aaaaaaaaaaa&t=48s');

  for (const [index, time] of [[2, '0s'], [3, '1e-7s']]) {
    await page.locator(`#marker-list [data-user-location="${index}"]`).click({ button: 'right' });
    await linkItem.click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()),
      `https://eraudio.ericangleton.com/aaaaaaaaaaa?t=${time}&autoplay=1`);
    await page.locator(`#marker-list [data-user-location="${index}"]`).click({ button: 'right' });
    await youtubeItem.click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'https://www.youtube.com/watch?v=aaaaaaaaaaa&t=0s');
  }
  await page.locator('.transport-btn.play').click({ button: 'right' });
  await plLocation.click({ button: 'right' });
  await youtubeItem.click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'https://www.youtube.com/watch?v=aaaaaaaaaaa&t=48s');
  await plLocation.click({ button: 'right' });
  await linkItem.click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()),
    'https://eraudio.ericangleton.com/aaaaaaaaaaa?t=48.123456789s&autoplay=0');
  await plLocation.click({ button: 'right' });
  await page.evaluate(() => { savedLocations.set('aaaaaaaaaaa', [18.375, 49, 0, 1e-7]); });
  await linkItem.click();
  assert.match(await page.locator('#event-status').textContent(), /saved location changed/i);
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()),
    'https://eraudio.ericangleton.com/aaaaaaaaaaa?t=48.123456789s&autoplay=0');

  await page.evaluate(() => { savedLocations.set('aaaaaaaaaaa', [18.375, 48.123456789, 0, 1e-7]); });
  await plLocation.click({ button: 'right' });
  await page.evaluate(() => { savedLocations.set('aaaaaaaaaaa', [18.375, 49, 0, 1e-7]); });
  await youtubeItem.click();
  assert.match(await page.locator('#event-status').textContent(), /saved location changed/i);
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()),
    'https://eraudio.ericangleton.com/aaaaaaaaaaa?t=48.123456789s&autoplay=0');

  await page.evaluate(() => {
    savedLocations.set('aaaaaaaaaaa', [18.375, 48.123456789, 0, 1e-7]);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async () => { throw new Error('Permission denied'); } }, configurable: true,
    });
  });
  await plLocation.click({ button: 'right' });
  await linkItem.click();
  assert.match(await page.locator('#event-status').textContent(), /could not copy.*clipboard permissions/i);
});

test('YouTube link copying works from the keyboard in Firefox', async (t) => {
  const { page } = await setup(t, () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text) => { window.copiedLink = text; } }, configurable: true,
    });
  }, { browserType: firefox });
  await page.setViewportSize({ width: 1400, height: 1000 });
  await openVideo(page, 'aaaaaaaaaaa');
  await page.getByRole('button', { name: 'DJ', exact: true }).click();
  await page.evaluate(() => { ytPlayer.duration = 90; ytPlayer.position = 18.375; });
  await page.locator('[data-pf="M+"]').click();
  await page.locator('#toggle-locations').click();
  await page.locator('#locations-list [data-location-index="0"]').focus();
  await page.keyboard.press('Shift+F10');
  assert.equal(await page.getByRole('menu', { name: 'List item actions' }).isVisible(), true);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.getByRole('menuitem', { name: 'COPY YOUTUBE LINK' }).evaluate((element) => element === document.activeElement), true);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.copiedLink !== undefined);
  assert.equal(await page.evaluate(() => window.copiedLink), 'https://www.youtube.com/watch?v=aaaaaaaaaaa&t=18s');
  assert.equal(await page.evaluate(() => ytPlayer.position), 18.375);
});

test('Google sign-in connects TOP when a previously connected YouTube account needs consent', async (t) => {
  const { page, historyRequests } = await setup(t, () => {
    localStorage.setItem('eraudio:youtube-reconnect:test.apps.googleusercontent.com', 'true');
    window.youtubeError = true;
  }, { unifiedSignIn: true });
  const google = page.locator('#account-google-button').getByRole('button', { name: 'Sign in with Google', exact: true });
  assert.equal(await google.count(), 1);
  assert.equal(await page.locator('#history-account-sign-in, #history-sign-out').count(), 0);
  assert.equal(await page.evaluate(() => window.identityPrompts), 0);
  await google.click();
  await page.waitForFunction(() => historySync?.token && !historySyncBusy);
  assert.equal(await page.locator('#account-label').innerText(), 'listener@example.test');
  assert.equal(await page.locator('#account-sign-out').isVisible(), true);
  assert.deepEqual(await page.evaluate(() => window.oauthRequests), [{
    client_id: 'test.apps.googleusercontent.com', prompt: 'none', login_hint: 'listener@example.test',
  }]);
  assert.equal(await page.evaluate(() => youtubeAccessToken), '');
  assert.match(await page.locator('#playlist-status').innerText(), /Select CONNECT YOUTUBE/);
  assert.ok(historyRequests.length > 0);
  assert.ok(historyRequests.every((request) => request.authorization === 'Bearer history-id-token'));
  await page.setViewportSize({ width: 320, height: 700 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.addInitScript(() => { window.autoIdentity = true; });
  await page.reload();
  await page.waitForFunction(() => historySync?.token && !historySyncBusy);
  assert.equal(await page.evaluate(() => window.oauthRequests.length), 1);
  assert.equal(await page.evaluate(() => youtubeAccessToken), '');
});

test('combined sign-in uses one direct-click button with saved API settings and reconnects after consent', async (t) => {
  const { page, historyRequests } = await setup(t, () => {
    localStorage.setItem('eraudio:youtube-credentials', JSON.stringify({
      googleClientId: 'legacy.apps.googleusercontent.com', youtubeApiKey: 'test-key',
    }));
  }, { combinedSignIn: true });
  assert.equal(await page.locator('#youtube-login').isHidden(), true);
  assert.equal(await page.getByRole('button', { name: 'Sign in with Google', exact: true }).isHidden(), true);
  await page.setViewportSize({ width: 320, height: 900 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.getByRole('button', { name: 'AUTHORIZE GOOGLE AND YOUTUBE' }).click();
  await page.waitForFunction(() => historySync?.token && youtubeAccessToken === 'test-token');
  assert.deepEqual(await page.evaluate(() => window.codeRequests), [{
    client_id: 'test.apps.googleusercontent.com',
    scope: 'openid email https://www.googleapis.com/auth/youtube.readonly',
    active: true,
  }]);
  assert.equal(await page.evaluate(() => window.oauthRequests.length), 0);
  assert.ok(historyRequests.some(({ path }) => path === '/google-code'));
  await page.waitForFunction(() => document.querySelectorAll('#playlist-select option').length === 6);
  await page.evaluate(() => google.accounts.id.options.callback({ credential: 'late-id-token', select_by: 'auto' }));
  assert.equal(await page.evaluate(() => historySync.token), 'history-id-token');
  assert.equal(await page.locator('#login-notice').isHidden(), true);
  const stored = await page.evaluate(() => Object.values(localStorage).join(' '));
  assert.ok(!stored.includes('history-id-token') && !stored.includes('test-token'));
  await page.locator('#youtube-settings').click();
  assert.equal(await page.locator('#client-id-input').isDisabled(), true);
  assert.equal(await page.locator('#client-id-input').inputValue(), 'test.apps.googleusercontent.com');
  assert.equal(await page.locator('#api-key-input').inputValue(), 'test-key');
  await page.locator('#credentials-form button[type="submit"]').click();
  assert.equal(await page.evaluate(() => youtubeAccessToken), 'test-token');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('eraudio:youtube-credentials')).youtubeApiKey), 'test-key');
  await page.locator('#account-sign-out:enabled').click();
  assert.equal(await page.evaluate(() => youtubeAccessToken), '');
  await page.getByRole('button', { name: 'AUTHORIZE GOOGLE AND YOUTUBE' }).click();
  await page.waitForFunction(() => historySync?.token && youtubeAccessToken === 'test-token');
  await page.addInitScript(() => { window.autoIdentity = true; });
  await page.reload();
  await page.waitForFunction(() => historySync?.token && youtubeAccessToken === 'test-token');
  assert.equal(await page.evaluate(() => window.identityPrompts), 1);
  assert.deepEqual(await page.evaluate(() => window.codeRequests), []);
  assert.deepEqual(await page.evaluate(() => window.oauthRequests), [{
    client_id: 'test.apps.googleusercontent.com', prompt: 'none', login_hint: 'listener@example.test',
  }]);
  await page.locator('#account-sign-out:enabled').click();
  await page.reload();
  await page.getByRole('button', { name: 'AUTHORIZE GOOGLE AND YOUTUBE' }).waitFor();
  assert.equal(await page.evaluate(() => Boolean(historySync?.token)), false);
  assert.equal(await page.evaluate(() => window.identityPrompts), 0);
  assert.deepEqual(await page.evaluate(() => window.oauthRequests), []);
});

test('rejected combined consent offers TOP-only sign-in and a direct-click YouTube connection', async (t) => {
  const { page, historyRequests } = await setup(t, () => { window.codeError = true; }, { combinedSignIn: true });
  const button = page.getByRole('button', { name: 'AUTHORIZE GOOGLE AND YOUTUBE' });
  await button.click();
  await page.waitForFunction(() => document.querySelector('#login-notice-message').textContent.includes('not completed'));
  assert.equal(historyRequests.length, 0);
  assert.equal(await button.isHidden(), true);
  await page.getByRole('button', { name: 'Sign in with Google', exact: true }).click();
  await page.waitForFunction(() => historySync?.token && !historySyncBusy);
  assert.equal(await page.evaluate(() => youtubeAccessToken), '');
  assert.deepEqual(await page.evaluate(() => window.oauthRequests), []);
  await page.getByRole('button', { name: 'CONNECT YOUTUBE', exact: true }).click();
  await page.waitForFunction(() => historySync?.token && youtubeAccessToken === 'test-token');
  assert.deepEqual(await page.evaluate(() => window.oauthActivations), [true]);
});

test('a blocked combined popup falls back to TOP without attempting another popup from the callback', async (t) => {
  const { page, historyRequests } = await setup(t, () => { window.codePopupError = true; }, { combinedSignIn: true });
  const button = page.getByRole('button', { name: 'AUTHORIZE GOOGLE AND YOUTUBE' });
  await button.click();
  await page.waitForFunction(() => document.querySelector('#login-notice-message').textContent.includes('popup_failed_to_open'));
  assert.equal(await button.isHidden(), true);
  assert.equal(historyRequests.length, 0);
  assert.deepEqual(await page.evaluate(() => window.oauthRequests), []);
  await page.getByRole('button', { name: 'Sign in with Google', exact: true }).click();
  await page.waitForFunction(() => historySync?.token && !historySyncBusy);
  assert.equal(await page.evaluate(() => youtubeAccessToken), '');
});

test('partial combined consent preserves TOP and permits retry without using an ungranted token', async (t) => {
  const { page, requests } = await setup(t, null, { combinedSignIn: true });
  await page.route('https://history.example.test/google-code', (route) =>
    route.fulfill({ json: { credential: 'history-id-token', accessToken: null } }));
  await page.getByRole('button', { name: 'AUTHORIZE GOOGLE AND YOUTUBE' }).click();
  await page.waitForFunction(() => historySync?.token && !historySyncBusy);
  assert.equal(await page.evaluate(() => youtubeAccessToken), '');
  assert.equal(requests.length, 0);
  assert.match(await page.locator('#login-notice-message').innerText(), /TOP is connected/);
  const connect = page.getByRole('button', { name: 'CONNECT YOUTUBE', exact: true });
  await page.evaluate(() => { window.youtubeGrantedScope = 'openid email'; });
  await connect.click();
  assert.ok(await page.evaluate(() => Boolean(historySync?.token)));
  assert.equal(await page.evaluate(() => youtubeAccessToken), '');
  assert.equal(requests.length, 0);
  assert.match(await page.locator('#login-notice-message').innerText(), /TOP remains connected/);
  await page.evaluate(() => { window.youtubeGrantedScope = 'https://www.googleapis.com/auth/youtube.readonly'; });
  await connect.click();
  await page.waitForFunction(() => youtubeAccessToken === 'test-token');
  assert.equal(await connect.isHidden(), true);
});

for (const failure of ['unconfigured', 'cors']) {
  test(`combined Worker failure (${failure}) retains an explicit TOP-only fallback`, async (t) => {
    const { page } = await setup(t, null, { combinedSignIn: true });
    await page.route('https://history.example.test/google-code', (route) => failure === 'cors'
      ? route.abort('failed')
      : route.fulfill({ status: 503, json: { error: 'Combined sign-in is not configured.' } }));
    await page.getByRole('button', { name: 'AUTHORIZE GOOGLE AND YOUTUBE' }).click();
    const fallback = page.getByRole('button', { name: 'Sign in with Google', exact: true });
    await fallback.waitFor();
    assert.match(await page.locator('#login-notice-message').innerText(), /TOP only/);
    if (failure === 'unconfigured') assert.match(await page.locator('#login-notice-message').innerText(), /HTTP 503/);
    await fallback.click();
    await page.waitForFunction(() => historySync?.token && !historySyncBusy);
    assert.equal(await page.evaluate(() => youtubeAccessToken), '');
    assert.deepEqual(await page.evaluate(() => window.oauthRequests), []);
  });
}

test('missing YouTube authorization still allows TOP-only sign-in and reports unavailable connection attempts', async (t) => {
  const { page } = await setup(t, null, { combinedSignIn: true });
  await page.addInitScript(() => { delete google.accounts.oauth2; });
  await page.reload();
  await page.getByRole('button', { name: 'Sign in with Google', exact: true }).click();
  await page.waitForFunction(() => historySync?.token && !historySyncBusy);
  await page.getByRole('button', { name: 'CONNECT YOUTUBE', exact: true }).click();
  assert.match(await page.locator('#login-notice-message').innerText(), /Google sign-in could not load/);
  assert.ok(await page.evaluate(() => Boolean(historySync?.token)));
  assert.equal(await page.evaluate(() => youtubeAccessToken), '');
});

test('failed combined-mode reconnection preserves TOP and cancels a late YouTube response on sign-out', async (t) => {
  const { page } = await setup(t, () => {
    localStorage.setItem('eraudio:account-reconnect', 'true');
    localStorage.setItem('eraudio:youtube-reconnect:test.apps.googleusercontent.com', 'true');
    window.autoIdentity = true;
    window.youtubeError = true;
  }, { combinedSignIn: true });
  await page.waitForFunction(() => window.oauthRequests.length === 1 && !historySyncBusy);
  assert.ok(await page.evaluate(() => Boolean(historySync?.token)));
  assert.equal(await page.evaluate(() => youtubeAccessToken), '');
  assert.deepEqual(await page.evaluate(() => window.codeRequests), []);
  await page.evaluate(() => { window.deferYouTube = true; });
  await page.getByRole('button', { name: 'CONNECT YOUTUBE', exact: true }).click();
  await page.locator('#account-sign-out:enabled').click();
  await page.evaluate(() => window.oauthCallbacks[1]({ access_token: 'late-token' }));
  assert.equal(await page.evaluate(() => youtubeAccessToken), '');
  assert.equal(await page.evaluate(() => historySync), null);
});

for (const [browserName, browserType] of [['Chromium', chromium], ['Firefox', firefox]]) {
  test(`connection hints follow sign-in and dismissal in ${browserName}`, { timeout: 30000 }, async (t) => {
    const { page } = await setup(t, null, { browserType, productionSignIn: true });
    const googleHint = page.locator('#google-connection-hint');
    const youtubeHint = page.locator('#youtube-connection-hint');
    await page.waitForFunction(() => !document.querySelector('#google-connection-hint').hidden);
    assert.equal(await youtubeHint.isVisible(), true);
    assert.equal(await googleHint.locator('.connection-hint-content span').textContent(), 'Sign in with Google to sync your listening history.');
    assert.equal(await youtubeHint.locator('.connection-hint-action').textContent(), 'After Google sign-in, connect YouTube to browse your playlists.');
    await page.setViewportSize({ width: 375, height: 720 });
    assert.equal(await googleHint.isVisible(), true);
    assert.equal(await youtubeHint.isVisible(), false);
    const hintBounds = await googleHint.boundingBox();
    assert.ok(hintBounds.x >= 0 && hintBounds.x + hintBounds.width <= 375);
    await page.setViewportSize({ width: 520, height: 720 });
    assert.equal(await youtubeHint.isVisible(), false);
    await page.setViewportSize({ width: 1280, height: 720 });

    await youtubeHint.click({ position: { x: 2, y: 2 } });
    assert.match(await page.locator('#login-notice-message').innerText(), /Sign in with Google in the main window first/);
    assert.deepEqual(await page.evaluate(() => window.oauthRequests), []);
    await googleHint.getByRole('button', { name: 'Sign in with Google', exact: true }).click();
    await page.waitForFunction(() => historySync?.token && !historySyncBusy);
    assert.equal(await googleHint.isHidden(), true);
    assert.equal(await youtubeHint.isVisible(), true);
    await youtubeHint.locator('.connection-hint-action').press('Enter');
    await page.waitForFunction(() => Boolean(youtubeAccessToken));
    assert.deepEqual(await page.evaluate(() => window.oauthActivations), [true]);
    assert.equal(await youtubeHint.isHidden(), true);

    await page.locator('#account-sign-out:enabled').click();
    assert.equal(await googleHint.isVisible(), true);
    assert.equal(await youtubeHint.isVisible(), true);
    assert.equal(await page.locator('#youtube-login').getAttribute('data-tooltip'), 'Connect your YouTube playlists');
    await page.getByRole('button', { name: 'Dismiss Google sign-in hint' }).click();
    assert.equal(await googleHint.isHidden(), true);
    assert.equal(await youtubeHint.isVisible(), true);
    assert.equal(await page.evaluate(() => Boolean(historySync?.token)), false);
    assert.equal(await page.evaluate(() => window.oauthRequests.length), 1);
    await page.setViewportSize({ width: 375, height: 720 });
    await page.waitForFunction(() => {
      const bounds = document.querySelector('#youtube-connection-hint').getBoundingClientRect();
      return bounds.left >= 0 && bounds.right <= innerWidth;
    });
    const youtubeBounds = await youtubeHint.boundingBox();
    assert.ok(youtubeBounds.x >= 0 && youtubeBounds.x + youtubeBounds.width <= 375);
    await page.evaluate(() => { document.querySelector('#login-notice').hidden = true; });
    await youtubeHint.click({ position: { x: youtubeBounds.width - 3, y: youtubeBounds.height - 3 } });
    assert.match(await page.locator('#login-notice-message').innerText(), /Sign in with Google in the main window first/);
    await page.getByRole('button', { name: 'Dismiss YouTube connection hint' }).press('Enter');
    assert.equal(await youtubeHint.isHidden(), true);
    assert.equal(await page.evaluate(() => window.oauthRequests.length), 1);
    await page.reload();
    await page.waitForFunction(() => !document.querySelector('#google-connection-hint').hidden);
    await page.setViewportSize({ width: 1280, height: 720 });
    assert.equal(await youtubeHint.isVisible(), true);
  });
}

test('connection hints do not advertise unavailable account controls', async (t) => {
  const { page } = await setup(t);
  await page.evaluate(() => stepConfigReady);
  assert.equal(await page.locator('#google-connection-hint').isHidden(), true);
  assert.equal(await page.locator('#youtube-connection-hint').isHidden(), true);
});

test('hosted Google history sign-in does not request YouTube until connected, then reconnects it silently', async (t) => {
  const { page, historyRequests, requests } = await setup(t, null, { productionSignIn: true });
  await page.locator('#youtube-login').click();
  assert.deepEqual(await page.evaluate(() => window.oauthRequests), []);
  assert.match(await page.locator('#login-notice-message').innerText(), /Sign in with Google in the main window first/);
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:youtube-reconnect:test.apps.googleusercontent.com')), null);
  await page.locator('#account-google-button').getByRole('button', { name: 'Sign in with Google', exact: true }).click();
  await page.waitForFunction(() => historySync?.token && !historySyncBusy);
  assert.deepEqual(await page.evaluate(() => window.oauthRequests), []);
  assert.deepEqual(await page.evaluate(() => window.codeRequests), []);
  assert.equal(await page.evaluate(() => youtubeAccessToken), '');
  assert.equal(await page.getByRole('button', { name: 'AUTHORIZE GOOGLE AND YOUTUBE' }).isHidden(), true);
  await page.locator('#youtube-login').click();
  await page.waitForFunction(() => document.querySelectorAll('#playlist-select option').length === 6);
  assert.deepEqual(await page.evaluate(() => window.oauthScopes), ['https://www.googleapis.com/auth/youtube.readonly']);
  assert.deepEqual(await page.evaluate(() => window.oauthRequests), [{
    client_id: 'test.apps.googleusercontent.com', prompt: '', login_hint: 'listener@example.test',
  }]);
  assert.ok(requests.every((request) => request.authorization === 'Bearer test-token'));
  assert.ok(historyRequests.every((request) => request.authorization === 'Bearer history-id-token'));
  await page.addInitScript(() => { window.autoIdentity = true; });
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll('#playlist-select option').length === 6);
  assert.equal(await page.evaluate(() => window.identityPrompts), 1);
  assert.deepEqual(await page.evaluate(() => window.oauthRequests), [{
    client_id: 'test.apps.googleusercontent.com', prompt: 'none', login_hint: 'listener@example.test',
  }]);
  await page.locator('#btn-hist').click();
  await page.locator('#account-sign-out:enabled').click();
  assert.equal(await page.evaluate(() => historySync), null);
  assert.equal(await page.evaluate(() => youtubeAccessToken), '');
  const stored = await page.evaluate(() => Object.values(localStorage).join(' '));
  assert.ok(!stored.includes('history-id-token') && !stored.includes('test-token') && !stored.includes('listener@example.test'));
});

test('sign-out clears both sessions and rejects late authorization and automatic sign-in', async (t) => {
  const { page } = await setup(t, () => {
    localStorage.setItem('eraudio:youtube-reconnect:test.apps.googleusercontent.com', 'true');
    window.deferYouTube = true;
  }, { unifiedSignIn: true });
  await page.locator('#account-google-button').getByRole('button', { name: 'Sign in with Google', exact: true }).click();
  await page.waitForFunction(() => historySync?.token && !historySyncBusy && window.oauthRequests.length === 1);
  await page.locator('#account-sign-out').click();
  await page.evaluate(() => {
    window.oauthCallbacks[0]({ access_token: 'late-token' });
    google.accounts.id.options.callback({ credential: 'history-id-token', select_by: 'auto' });
  });
  assert.equal(await page.evaluate(() => youtubeAccessToken), '');
  assert.equal(await page.evaluate(() => historySync), null);
  assert.equal(await page.evaluate(() => window.identityAutoSelectDisabled && window.identityCancelled), true);
  await page.addInitScript(() => { window.autoIdentity = true; });
  await page.reload();
  await page.waitForFunction(() => accountClientId !== '');
  assert.equal(await page.evaluate(() => window.identityPrompts), 0);
  assert.deepEqual(await page.evaluate(() => window.oauthRequests), []);
  await page.locator('#account-google-button').getByRole('button', { name: 'Sign in with Google', exact: true }).click();
  await page.waitForFunction(() => historySync?.token && !historySyncBusy);
});

test('failed YouTube reconnection leaves history signed in and offers manual reconnection', async (t) => {
  const { page } = await setup(t, () => {
    localStorage.setItem('eraudio:account-reconnect', 'true');
    localStorage.setItem('eraudio:youtube-reconnect:test.apps.googleusercontent.com', 'true');
    window.autoIdentity = true;
    window.youtubeError = true;
  }, { unifiedSignIn: true });
  await page.waitForFunction(() => window.oauthRequests.length === 1 && !historySyncBusy);
  assert.ok(await page.evaluate(() => Boolean(historySync?.token)));
  assert.equal(await page.evaluate(() => youtubeAccessToken), '');
  assert.match(await page.locator('#playlist-status').innerText(), /Select CONNECT YOUTUBE/);
  await page.evaluate(() => { window.youtubeError = false; });
  await page.locator('#youtube-login').click();
  await page.waitForFunction(() => youtubeAccessToken === 'test-token');
});

for (const failure of ['youtubePopupError', 'youtubeThrow']) {
  test(`automatic YouTube failure (${failure}) preserves TOP and permits manual connection`, async (t) => {
    const { page } = await setup(t, () => {
      localStorage.setItem('eraudio:youtube-reconnect:test.apps.googleusercontent.com', 'true');
      window.deferYouTube = true;
    }, { unifiedSignIn: true });
    await page.evaluate((failure) => { window[failure] = true; }, failure);
    await page.locator('#account-google-button').getByRole('button', { name: 'Sign in with Google', exact: true }).click();
    await page.waitForFunction(() => historySync?.token && !historySyncBusy && window.oauthRequests.length === 1);
    assert.equal(await page.evaluate(() => youtubeAccessToken), '');
    assert.match(await page.locator('#playlist-status').innerText(), /Select CONNECT YOUTUBE/);
    await page.evaluate((failure) => { window[failure] = false; window.deferYouTube = false; }, failure);
    await page.locator('#youtube-login').click();
    await page.waitForFunction(() => youtubeAccessToken === 'test-token');
    assert.ok(await page.evaluate(() => Boolean(historySync?.token)));
  });
}

test('expired history sign-in reconnects once and shared-computer pairing suppresses Google reconnection', async (t) => {
  const { page, setHistoryStateStatus } = await setup(t, null, { unifiedSignIn: true });
  await page.locator('#account-google-button').getByRole('button', { name: 'Sign in with Google', exact: true }).click();
  await page.waitForFunction(() => historySync?.token && !historySyncBusy);
  setHistoryStateStatus(401);
  await page.evaluate(() => syncHistory());
  assert.equal(await page.evaluate(() => window.identityPrompts), 1);
  assert.equal(await page.evaluate(() => historySync.token), null);
  await page.evaluate(() => syncHistory());
  assert.equal(await page.evaluate(() => window.identityPrompts), 1);
  setHistoryStateStatus(200);
  await page.locator('#account-google-button').getByRole('button', { name: 'Sign in with Google', exact: true }).click();
  await page.waitForFunction(() => historySync?.token && !historySyncBusy);
  await page.locator('#account-sign-out').click();
  await page.locator('#btn-hist').click();
  await page.locator('#history-sync-help').click();
  setHistoryStateStatus(401);
  const youtubeAttempts = await page.evaluate(() => window.oauthRequests.length);
  await page.locator('#history-shared-start').click();
  await page.evaluate(() => google.accounts.id.options.callback({ credential: 'history-id-token', select_by: 'auto' }));
  assert.equal(await page.evaluate(() => historySync), null);
  assert.equal(await page.evaluate(() => window.oauthRequests.length), youtubeAttempts);
  assert.equal(await page.evaluate(() => window.identityCancelled), true);
  await page.locator('#shared-pair-cancel').click();
});

test('transport mode navigates the selected PL markers and keeps playback state', async (t) => {
  const { page } = await setup(t);
  await openVideo(page, 'aaaaaaaaaaa');
  await page.evaluate(() => {
    ytPlayer.duration = 90;
    ytPlayer.position = 15;
    ytPlayer.pauseVideo();
    playingTrack.markers = {
      chapters: [{ start: 0, title: 'First' }, { start: 10, title: 'Second' }, { start: 30, title: 'Third' }],
      timestamps: [{ start: 0, title: 'First' }, { start: 20, title: 'Other' }, { start: 100, title: 'Out of range' }],
      duration: 90,
    };
    renderMarkers();
  });
  await page.locator('#btn-pl').click();
  await page.getByRole('button', { name: 'Next track' }).click({ button: 'right' });
  await page.getByRole('menuitemradio', { name: 'CURRENT PL' }).click();
  const next = page.getByRole('button', { name: 'Next PL item' });
  const previous = page.getByRole('button', { name: 'Previous PL item' });
  await next.click();
  assert.equal(await page.evaluate(() => ytPlayer.getCurrentTime()), 30);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 2);
  assert.equal(await page.locator('#marker-list [data-marker="2"]').evaluate((item) => item.classList.contains('active')), true);
  await next.click();
  assert.match(await page.locator('#event-status').textContent(), /last PL item/);
  await previous.click();
  assert.equal(await page.evaluate(() => ytPlayer.getCurrentTime()), 10);
  await previous.click();
  assert.equal(await page.evaluate(() => ytPlayer.getCurrentTime()), 0);
  await previous.click();
  assert.match(await page.locator('#event-status').textContent(), /first PL item/);

  await page.locator('#marker-view-toggle').click();
  await next.click();
  assert.equal(await page.evaluate(() => ytPlayer.getCurrentTime()), 20);
  await next.click();
  assert.match(await page.locator('#event-status').textContent(), /last PL item/);
  assert.equal(await page.evaluate(() => ytPlayer.getCurrentTime()), 20);

  await page.reload();
  assert.equal(await page.getByRole('button', { name: 'Next PL item' }).count(), 1);
  await page.getByRole('button', { name: 'Previous PL item' }).focus();
  await page.keyboard.press('Shift+F10');
  assert.equal(await page.getByRole('menuitemradio', { name: 'CURRENT PL' }).getAttribute('aria-checked'), 'true');
  await page.getByRole('menuitemradio', { name: 'VIDEOS' }).click();
  assert.equal(await page.getByRole('button', { name: 'Next track' }).count(), 1);
});

test('transport PL mode navigates saved locations and reports an empty view', async (t) => {
  const { page } = await setup(t);
  await openVideo(page, 'aaaaaaaaaaa');
  await page.evaluate(() => {
    ytPlayer.duration = 90;
    ytPlayer.position = 5;
    savedLocations.set('aaaaaaaaaaa', [60, 10, 30, 100]);
    renderMarkers();
  });
  await page.locator('#btn-pl').click();
  await page.locator('#marker-source-toggle').click();
  await page.getByRole('button', { name: 'Previous track' }).click({ button: 'right' });
  await page.getByRole('menuitemradio', { name: 'CURRENT PL' }).click();
  await page.getByRole('button', { name: 'Next PL item' }).click();
  assert.equal(await page.evaluate(() => ytPlayer.getCurrentTime()), 10);
  assert.equal(await page.evaluate(() => selectedLocation.index), 1);
  await page.getByRole('button', { name: 'Next PL item' }).click();
  assert.equal(await page.evaluate(() => ytPlayer.getCurrentTime()), 30);
  await page.getByRole('button', { name: 'Previous PL item' }).click();
  assert.equal(await page.evaluate(() => ytPlayer.getCurrentTime()), 10);
  await page.evaluate(() => { savedLocations.clear(); renderMarkers(); });
  await page.getByRole('button', { name: 'Next PL item' }).click();
  assert.match(await page.locator('#event-status').textContent(), /No playable items/);
});

test('PL navigation mode does not change automatic next-video playback', async (t) => {
  const { page } = await setup(t);
  await page.locator('#btn-vid').click();
  await signIn(page);
  await page.locator('#playlist-select').selectOption('youtube:list-a');
  await page.waitForFunction(() => document.querySelectorAll('#playlist-list button').length === 3);
  await page.locator('#playlist-list button').first().click({ clickCount: 2 });
  await page.getByRole('button', { name: 'Next track' }).click({ button: 'right' });
  await page.getByRole('menuitemradio', { name: 'CURRENT PL' }).click();
  await page.evaluate(() => onPlayerStateChange({ data: YT.PlayerState.ENDED }));
  assert.deepEqual((await page.evaluate(() => window.playerEvents)).slice(-1), [['play', 'bbbbbbbbbbb']]);
});

test('brand pronunciation tooltip matches the README and works on hover and keyboard focus', async (t) => {
  const { page } = await setup(t);
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  const pronunciation = readme.split(/\r?\n/).find((line) => line.startsWith('**ErAudio:**')).replaceAll('**', '');
  const brand = page.locator('.title-bar-brand');
  assert.equal(await brand.getAttribute('data-tooltip'), pronunciation);
  assert.equal(await page.locator('#brand-pronunciation').textContent(), pronunciation);
  await page.setViewportSize({ width: 320, height: 480 });
  await brand.hover();
  const hovered = await brand.evaluate((element) => {
    const tooltip = getComputedStyle(element, '::after');
    return { visibility: tooltip.visibility, left: element.getBoundingClientRect().left + parseFloat(tooltip.left) };
  });
  assert.equal(hovered.visibility, 'visible');
  assert.ok(hovered.left >= 0);
  await page.mouse.move(319, 479);
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.matches('.title-bar-help')), true);
  await page.keyboard.press('Tab');
  assert.equal(await brand.evaluate((element) => document.activeElement === element), true);
  assert.equal(await brand.evaluate((element) => getComputedStyle(element, '::after').visibility), 'visible');
});

test('timer and title overlay the spectrum without losing playback controls', { timeout: 20000 }, async (t) => {
  const { page } = await setup(t);
  await openVideo(page, 'aaaaaaaaaaa');
  await page.evaluate(() => {
    ytPlayer.duration = 180;
    ytPlayer.position = 45;
    onPlayerStateChange({ data: YT.PlayerState.PLAYING });
    updateTimeDisplay(45, 180);
  });
  const timer = page.locator('#timer-display');
  assert.equal(await page.locator('#playback-indicator').isVisible(), true);
  assert.equal(await page.locator('#time-display').textContent(), '00:45');
  const layout = await page.evaluate(() => {
    const canvas = document.querySelector('#live-spectrum').getBoundingClientRect();
    const timer = document.querySelector('#timer-display').getBoundingClientRect();
    const title = document.querySelector('.marquee-container').getBoundingClientRect();
    return {
      inside: [timer, title].every((rect) => rect.top >= canvas.top && rect.bottom <= canvas.bottom
        && rect.left >= canvas.left && rect.right <= canvas.right),
      animated: getComputedStyle(document.querySelector('#track-title')).animationName,
      timerBackground: getComputedStyle(document.querySelector('#timer-display')).backgroundColor,
      titleBackground: getComputedStyle(document.querySelector('.marquee-container')).backgroundColor,
    };
  });
  assert.equal(layout.inside, true);
  assert.equal(layout.animated, 'marquee');
  assert.equal(layout.timerBackground, 'rgba(0, 0, 0, 0)');
  assert.equal(layout.titleBackground, 'rgba(0, 0, 0, 0)');

  await timer.click();
  assert.equal(await page.locator('#time-display').textContent(), '-02:15');
  assert.equal(await timer.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  await timer.press('Enter');
  assert.equal(await page.locator('#time-display').textContent(), '00:45');
  await page.evaluate(() => onPlayerStateChange({ data: YT.PlayerState.PAUSED }));
  assert.equal(await page.locator('#playback-indicator').isHidden(), true);

  const spectrum = page.locator('#live-spectrum');
  const canvas = await spectrum.boundingBox();
  await page.mouse.click(canvas.x + canvas.width / 2, canvas.y + canvas.height - 5, { button: 'right' });
  assert.equal(await page.locator('#spectrum-settings').isVisible(), true);
  await page.keyboard.press('Escape');
  await page.locator('#visualizer-play').focus();
  await page.keyboard.press('Shift+F10');
  assert.equal(await page.locator('#spectrum-settings').isVisible(), true);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 320, height: 480 });
  const narrowTimer = await timer.boundingBox();
  const narrowSpectrum = await page.locator('#live-spectrum').boundingBox();
  assert.ok(narrowTimer.x >= narrowSpectrum.x && narrowTimer.x + narrowTimer.width <= narrowSpectrum.x + narrowSpectrum.width);
  await timer.click();
  assert.equal(await page.locator('#time-display').textContent(), '-02:15');
});

test('right-clicking the visualizer toggles its interactive frequency settings', { timeout: 20000 }, async (t) => {
  const { page } = await setup(t);
  await openVideo(page, 'aaaaaaaaaaa');
  await page.locator('#live-spectrum').scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelector('#video-window').classList.contains('video-floating'));
  await page.evaluate(() => positionFloatingVideo((innerWidth - videoWindow.offsetWidth) / 2, 0));
  const canvas = await page.locator('#live-spectrum').boundingBox();
  const settings = page.locator('#spectrum-settings');
  const left = { x: canvas.x + 5, y: canvas.y + canvas.height - 5 };
  const right = { x: canvas.x + canvas.width - 5, y: canvas.y + canvas.height - 5 };
  await page.mouse.click(left.x, left.y, { button: 'right' });
  assert.equal(await settings.isVisible(), true);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  const peaks = page.getByRole('checkbox', { name: 'DECAYING PEAKS' });
  await peaks.uncheck();
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  await peaks.check();
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  const colors = page.getByRole('checkbox', { name: 'DYNAMIC COLORS' });
  await colors.uncheck();
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  await colors.check();
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  const slider = await page.locator('#spectrum-bands').boundingBox();
  const sliderY = slider.y + slider.height / 2;
  await page.mouse.move(slider.x + slider.width * 0.35, sliderY);
  await page.mouse.down();
  await page.mouse.move(slider.x + slider.width * 0.75, sliderY, { steps: 5 });
  await page.mouse.up();
  const draggedBands = Number(await page.locator('#spectrum-bands').inputValue());
  assert.ok(draggedBands > 192);
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:spectrum-bands')), String(draggedBands));
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  const bandCount = page.getByRole('spinbutton', { name: 'Spectrum band count' });
  await bandCount.click();
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  await bandCount.fill('64');
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:spectrum-bands')), '64');
  await page.mouse.click(right.x, right.y, { button: 'right' });
  assert.equal(await settings.isHidden(), true);
  await page.mouse.click(left.x, left.y, { button: 'right' });
  assert.equal(await settings.isVisible(), true);
  assert.equal(await page.locator('#spectrum-bands').inputValue(), '64');
  await settings.click({ button: 'right', position: { x: 5, y: 5 } });
  assert.equal(await settings.isHidden(), true);
  await page.mouse.click(left.x, left.y, { button: 'right' });
  assert.equal(await settings.isVisible(), true);
  await page.mouse.click(right.x, right.y);
  assert.equal(await settings.isHidden(), true);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 2);
  await page.mouse.click(left.x, left.y, { button: 'right' });
  await bandCount.click();
  await bandCount.fill('96');
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 2);
  assert.equal(await settings.isVisible(), true);
});

test('visualizer fullscreen keeps the timer and title at the top without interrupting playback', { timeout: 45000 }, async (t) => {
  const { page } = await setup(t, () => {
    let handle;
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        setCaptureHandleConfig(config) { handle = config.handle; },
        async getDisplayMedia() {
          const context = new AudioContext();
          const [audio] = context.createMediaStreamDestination().stream.getAudioTracks();
          const video = { stop() {}, getCaptureHandle: () => ({ handle }) };
          window.endTestAudioSharing = () => {
            audio.dispatchEvent(new Event('ended'));
            return context.close();
          };
          return { getAudioTracks: () => [audio], getVideoTracks: () => [video], getTracks: () => [audio, video] };
        },
      },
    });
  });
  await openVideo(page, 'aaaaaaaaaaa');
  await page.waitForFunction(() => playingTrack?.title === 'Local video');
  const fullscreen = page.locator('#visualizer-fullscreen');
  const canvas = page.locator('#live-spectrum');
  const timer = page.locator('#timer-display');
  const title = page.locator('.marquee-container');
  assert.equal(await fullscreen.isHidden(), true);
  await fullscreen.evaluate((button) => button.click());
  assert.equal(await page.evaluate(() => document.fullscreenElement), null);
  await page.getByRole('button', { name: 'SHARE TAB AUDIO FOR VISUALIZER' }).click();
  await fullscreen.waitFor({ state: 'visible' });

  await page.locator('#btn-video').click();
  await page.evaluate(() => ytPlayer.playVideo());
  await fullscreen.scrollIntoViewIfNeeded();
  await page.evaluate(() => positionFloatingVideo(0, innerHeight));
  await fullscreen.click();
  await page.getByRole('button', { name: 'Exit visualizer fullscreen' }).waitFor();
  assert.equal(await page.locator('#video-window').isVisible(), true);
  assert.equal(await page.evaluate(() => playerVisible()), true);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  await fullscreen.click();
  await page.getByRole('button', { name: 'Enter visualizer fullscreen' }).waitFor();
  await page.evaluate(() => positionFloatingVideo(0, innerHeight));
  await page.evaluate(() => onPlayerStateChange({ data: YT.PlayerState.PLAYING }));
  const original = await canvas.boundingBox();

  await page.getByRole('button', { name: 'Hide visualizer' }).click();
  assert.equal(await canvas.isHidden(), true);
  assert.equal(await fullscreen.isHidden(), true);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  await page.evaluate(() => {
    onPlayerStateChange({ data: YT.PlayerState.PLAYING });
    window.visualizerTestCounts = { tempo: 0, draws: 0 };
    const updateTempo = liveTempo.update.bind(liveTempo);
    liveTempo.update = (...args) => {
      window.visualizerTestCounts.tempo++;
      return updateTempo(...args);
    };
    const draw = ErAudioSpectrum.prototype.draw;
    ErAudioSpectrum.prototype.draw = function (...args) {
      window.visualizerTestCounts.draws++;
      return draw.apply(this, args);
    };
  });
  await page.waitForFunction(() => window.visualizerTestCounts.tempo >= 2);
  assert.equal(await page.evaluate(() => window.visualizerTestCounts.draws), 0);
  await page.getByRole('button', { name: 'Show visualizer' }).click();
  await page.waitForFunction(() => window.visualizerTestCounts.draws > 0);
  assert.deepEqual(await canvas.boundingBox(), original);
  await fullscreen.click();
  await page.getByRole('button', { name: 'Exit visualizer fullscreen' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Hide visualizer' }).isHidden(), true);
  assert.ok((await canvas.boundingBox()).height > 38);
  await fullscreen.click();
  await page.getByRole('button', { name: 'Enter visualizer fullscreen' }).waitFor();
  assert.deepEqual(await canvas.boundingBox(), original);

  await fullscreen.click();
  await page.getByRole('button', { name: 'Exit visualizer fullscreen' }).waitFor();
  const layout = await page.evaluate(() => {
    const spectrum = document.querySelector('#live-spectrum').getBoundingClientRect();
    return { x: spectrum.x, y: spectrum.y, rightGap: innerWidth - spectrum.right,
      bottomGap: innerHeight - spectrum.bottom };
  });
  for (const inset of Object.values(layout)) assert.ok(Math.abs(inset) < 1);
  const [timerBox, titleBox, buttonBox] = await Promise.all([timer.boundingBox(), title.boundingBox(), fullscreen.boundingBox()]);
  assert.ok(timerBox.y < 8 && titleBox.y < 8 && titleBox.width > 0);
  assert.ok(timerBox.x + timerBox.width <= titleBox.x && titleBox.x + titleBox.width <= buttonBox.x);
  assert.match(await title.innerText(), /Local video/);
  await timer.click();
  assert.equal(await timer.getAttribute('aria-pressed'), 'true');
  await page.mouse.click(100, 100, { button: 'right' });
  assert.equal(await page.locator('#spectrum-settings').isVisible(), true);
  assert.equal(await page.locator('#spectrum-bands').evaluate((input) => input === document.activeElement), true);
  await fullscreen.click();
  await page.getByRole('button', { name: 'Enter visualizer fullscreen' }).waitFor();
  assert.deepEqual(await canvas.boundingBox(), original);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);

  for (const key of ['Escape', 'a']) {
    await fullscreen.click();
    await page.getByRole('button', { name: 'Exit visualizer fullscreen' }).waitFor();
    await page.keyboard.press(key);
    await page.getByRole('button', { name: 'Enter visualizer fullscreen' }).waitFor();
    assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  }

  await fullscreen.click();
  await page.getByRole('button', { name: 'Exit visualizer fullscreen' }).waitFor();
  await page.keyboard.press('Space');
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 2);
  assert.notEqual(await page.evaluate(() => document.fullscreenElement), null);
  await page.keyboard.press('Space');
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  const tapCount = await page.evaluate(() => bpmTaps.get('live-bpm').length);
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('Shift+Space');
  assert.equal(await page.evaluate(() => bpmTaps.get('live-bpm').length), tapCount);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  assert.notEqual(await page.evaluate(() => document.fullscreenElement), null);
  const fullscreenTapCount = await page.evaluate(() => bpmTaps.get('live-bpm').length);
  await page.keyboard.press('ShiftLeft');
  assert.equal(await page.evaluate(() => bpmTaps.get('live-bpm').length), fullscreenTapCount + 1);
  assert.notEqual(await page.evaluate(() => document.fullscreenElement), null);
  const fullscreenFrame = page.locator('#yt-player');
  const fullscreenWidth = (await fullscreenFrame.boundingBox()).width;
  await page.locator('#video-resize').focus();
  await page.keyboard.press('ArrowLeft');
  assert.equal((await fullscreenFrame.boundingBox()).width, fullscreenWidth - 10);
  assert.equal(await page.evaluate(() => playerVisible()), true);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  assert.notEqual(await page.evaluate(() => document.fullscreenElement), null);
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('s');
  await page.getByRole('button', { name: 'Enter visualizer fullscreen' }).waitFor();

  await fullscreen.click();
  await page.getByRole('button', { name: 'Exit visualizer fullscreen' }).waitFor();
  await page.evaluate(() => { window.fullscreenPlayerFrame = document.querySelector('#yt-player'); });
  await page.locator('#video-expand').click();
  await page.waitForFunction(() => document.fullscreenElement === null);
  assert.equal(await page.locator('#btn-video').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#yt-player').evaluate((element) => element === window.fullscreenPlayerFrame), true);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  await fullscreen.click();
  await page.getByRole('button', { name: 'Exit visualizer fullscreen' }).waitFor();
  assert.equal(await page.locator('#video-window').isVisible(), true);
  assert.equal(await page.evaluate(() => playerVisible()), true);
  assert.equal(await page.locator('#yt-player').evaluate((element) => element === window.fullscreenPlayerFrame), true);
  await page.evaluate(() => ytPlayer.playVideo());
  await page.locator('#video-close').click();
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 2);
  await page.locator('#visualizer-play').click({ position: { x: 50, y: 200 } });
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  assert.equal(await page.evaluate(() => playerVisible()), true);
  await page.evaluate(() => window.endTestAudioSharing());
  await page.waitForFunction(() => document.fullscreenElement === null);
  assert.equal(await fullscreen.isHidden(), true);
});

test('the visualizer uses the transport play and pause actions', { timeout: 20000 }, async (t) => {
  const { page } = await setup(t);
  await openVideo(page, 'aaaaaaaaaaa');
  await showVisualizerWithFloatingVideo(page);
  const syncPlayerUi = () => page.evaluate(() => onPlayerStateChange({ data: ytPlayer.getPlayerState() }));
  await syncPlayerUi();

  const visualizer = page.locator('#visualizer-play');
  const transport = page.locator('.transport-btn.play');
  const box = await visualizer.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 5);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 2);
  await syncPlayerUi();
  assert.equal(await transport.getAttribute('aria-label'), 'Play');
  assert.equal(await visualizer.getAttribute('aria-label'), 'Play from visualizer');
  assert.equal(await page.locator('#playback-indicator').isHidden(), true);

  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 5);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  await syncPlayerUi();
  assert.equal(await transport.getAttribute('aria-label'), 'Pause');
  assert.equal(await visualizer.getAttribute('aria-label'), 'Pause from visualizer');
  assert.equal(await page.locator('#playback-indicator').isVisible(), true);

  await visualizer.press('Space');
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 2);
});

test('Shift-drag draws temporary live spectra without toggling playback', { timeout: 20000 }, async (t) => {
  const { page } = await setup(t, () => {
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
          return { getVideoTracks: () => [video], getAudioTracks: () => [audio], getTracks: () => [video, audio] };
        },
      },
    });
    window.MediaStream = class {};
    window.AudioContext = class {
      sampleRate = 44100;
      state = 'running';
      createAnalyser() {
        return {
          fftSize: 0,
          get frequencyBinCount() { return this.fftSize / 2; },
          getFloatFrequencyData(bins) { bins.fill(-55); },
        };
      }
      createMediaStreamSource() { return { connect() {} }; }
      async resume() {}
      async close() { this.state = 'closed'; }
    };
  });
  await openVideo(page, 'aaaaaaaaaaa');
  await showVisualizerWithFloatingVideo(page);
  const surface = page.locator('#visualizer-play');
  const box = await surface.boundingBox();
  const x = box.x + box.width * 0.3;
  const y = box.y + box.height * 0.75;

  await page.keyboard.down('ShiftLeft');
  await page.mouse.click(x, y);
  await page.keyboard.up('ShiftLeft');
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  assert.match(await page.locator('#live-level-status').textContent(), /Share tab audio to draw/);

  await page.getByRole('button', { name: 'SHARE TAB AUDIO FOR VISUALIZER' }).click();
  await page.waitForFunction(() => document.querySelector('#live-level-setup').hidden);
  await page.keyboard.down('ShiftLeft');
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 80, y - 10, { steps: 8 });
  assert.ok(await page.evaluate(() => drawnSpectrum.strokes[0].points.length > 2));
  assert.equal(await page.evaluate(() => drawnSpectrum.strokes[0].expiresAt), Infinity);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  await page.mouse.up();
  await page.keyboard.up('ShiftLeft');
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  assert.equal(await page.evaluate(() => drawnSpectrum.strokes.length), 1);
  assert.ok(await page.evaluate(() => drawnSpectrum.strokes[0].points.length > 2));
  const lifetime = await page.evaluate(() => drawnSpectrum.strokes[0].expiresAt - performance.now());
  assert.ok(lifetime > 9500 && lifetime <= 10000);

  await page.keyboard.down('ShiftRight');
  await page.mouse.move(x, y - 20);
  await page.mouse.down();
  await page.mouse.move(x + 70, y - 20, { steps: 7 });
  await page.keyboard.up('ShiftRight');
  await page.mouse.up();
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  assert.equal(await page.evaluate(() => drawnSpectrum.strokes.length), 2);

  const expiration = await page.evaluate(() => {
    const first = drawnSpectrum.strokes[0].expiresAt;
    const context = spectrum.getContext('2d');
    drawnSpectrum.draw(context, new Float32Array([1]), first - 1, 1);
    const before = drawnSpectrum.strokes.length;
    drawnSpectrum.draw(context, new Float32Array([1]), first, 1);
    return { before, after: drawnSpectrum.strokes.length };
  });
  assert.equal(expiration.before, 2);
  assert.equal(expiration.after, 1);
  await page.mouse.click(x, y);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 2);
  await page.evaluate(() => window.stopSharedAudio());
  assert.equal(await page.evaluate(() => drawnSpectrum.strokes.length), 0);
});

test('the track title handles both mouse buttons without toggling playback', { timeout: 20000 }, async (t) => {
  const { page } = await setup(t);
  await openVideo(page, 'aaaaaaaaaaa');
  await showVisualizerWithFloatingVideo(page);
  await page.waitForFunction(() => playingTrack?.title === 'Local video');
  const trackTitle = page.locator('#track-title');
  await trackTitle.evaluate((element) => { element.textContent = 'A long video title with more text to reveal. '.repeat(10); });
  const container = await page.locator('.marquee-container').boundingBox();
  const x = container.x + container.width / 2;
  const y = container.y + container.height / 2;
  const bounds = () => trackTitle.evaluate((element) => {
    const title = element.getBoundingClientRect();
    const container = element.parentElement;
    const clip = container.getBoundingClientRect();
    const style = getComputedStyle(container);
    return {
      left: title.left,
      leading: title.left - clip.left - parseFloat(style.paddingLeft),
      trailing: title.right - clip.right + parseFloat(style.paddingRight),
      animation: getComputedStyle(element).animationName,
    };
  });

  await page.mouse.click(x, y, { button: 'left' });
  const start = await bounds();
  assert.equal(start.animation, 'none');
  assert.ok(Math.abs(start.leading) < 1);
  assert.ok(start.trailing > 0);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  assert.equal(await page.locator('#spectrum-settings').isHidden(), true);
  await trackTitle.evaluate((element) => new Promise((resolve) => {
    element.addEventListener('animationstart', resolve, { once: true });
  }));

  // Freeze the title partway through scrolling so the grab position is reproducible.
  await trackTitle.evaluate((element) => {
    const [animation] = element.getAnimations();
    const titleWidth = element.getBoundingClientRect().width;
    const overflow = titleWidth - element.parentElement.clientWidth;
    animation.pause();
    animation.currentTime = animation.effect.getTiming().duration * overflow / (4 * titleWidth);
  });
  const beforeDrag = await bounds();
  assert.ok(beforeDrag.leading < -1);
  assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, { x, y }), 'track-title');
  await page.mouse.move(x, y);
  await page.mouse.down();
  assert.ok(Math.abs((await bounds()).leading - beforeDrag.leading) < 1);
  await page.mouse.move(Math.floor(container.x), y);
  const leftEdge = await bounds();
  assert.ok(Math.abs(leftEdge.trailing) < 1, `title end is ${leftEdge.trailing}px from the right inset`);
  await page.mouse.move(Math.ceil(container.x + container.width), y);
  const rightEdge = await bounds();
  const rightInset = await trackTitle.evaluate((element) => {
    const clip = element.parentElement;
    return clip.getBoundingClientRect().right - parseFloat(getComputedStyle(clip).paddingRight);
  });
  assert.ok(Math.abs(rightEdge.left - rightInset) < 1, `title start is ${rightEdge.left - rightInset}px from the right inset`);
  const releaseX = Math.ceil(container.x + container.width) - 12;
  await page.mouse.move(releaseX, y);
  const releasedAt = await bounds();
  assert.ok(releasedAt.leading > 0, 'the title can be released past the left inset');
  assert.ok(releasedAt.left < rightEdge.left);
  await page.mouse.move(releaseX, container.y + container.height + 5);
  await page.mouse.up();
  const resumedOffset = (time) => trackTitle.evaluate((element, time) => {
    const [animation] = element.getAnimations();
    animation.currentTime = time;
    return element.getBoundingClientRect().left;
  }, time);
  const resumedAt = await resumedOffset(0);
  assert.ok(Math.abs(resumedAt - releasedAt.left) < 1);
  assert.ok(await resumedOffset(100) < resumedAt - 1);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);

  await page.mouse.move(x, y);
  await page.mouse.down({ button: 'right' });
  assert.deepEqual(await bounds(), start);
  await page.mouse.move(0, y, { steps: 5 });
  const end = await bounds();
  assert.ok(end.leading < 0);
  assert.ok(Math.abs(end.trailing) < 1, `title end is ${end.trailing}px from the right inset`);
  await page.mouse.up({ button: 'right' });
  assert.deepEqual(await bounds(), end);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  assert.equal(await page.locator('#spectrum-settings').isHidden(), true);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#track-title')).animationName === 'marquee');
});

for (const browserType of [chromium, firefox]) test(`VID floats the same playing video in ${browserType.name()}`, async (t) => {
  const { page } = await setup(t, undefined, { browserType });
  assert.equal(await page.getByRole('button', { name: 'VID', exact: true }).count(), 1);
  const toggle = page.locator('#btn-video');
  const pane = page.locator('#video-window');
  const frame = page.locator('#yt-player');
  assert.equal(await pane.getAttribute('aria-hidden'), 'false');
  assert.equal(await pane.evaluate((element) => element.hidden || element.inert), false);
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.getByRole('region', { name: 'Video', exact: true }).count(), 1);
  await openVideo(page, 'aaaaaaaaaaa');
  await page.evaluate(() => {
    ytPlayer.position = 42;
    window.originalPlayerFrame = document.querySelector('#yt-player');
  });
  const events = await page.evaluate(() => window.playerEvents);

  for (const width of [800, 320]) {
    await page.setViewportSize({ width, height: 800 });
    assert.equal(await pane.evaluate((element) => !element.hidden && !element.inert), true);
    assert.equal(await pane.getAttribute('aria-hidden'), 'false');
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.getByRole('region', { name: 'Video', exact: true }).count(), 1);
    assert.equal(await page.locator('#video-floating-title').isHidden(), true);
    const paneBox = await pane.boundingBox();
    const frameBox = await frame.boundingBox();
    assert.ok(Math.abs(frameBox.width - (paneBox.width - 2)) < 1);
    assert.ok(Math.abs(frameBox.height - (paneBox.height - 2)) < 1);
    assert.ok(frameBox.width >= 200 && frameBox.height >= 200);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await toggle.click();
    assert.equal(await pane.evaluate((element) => !element.hidden && !element.inert), true);
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
    assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
    assert.equal(await page.evaluate(() => ytPlayer.getCurrentTime()), 42);
    assert.equal(await frame.evaluate((element) => element === window.originalPlayerFrame), true);
    assert.deepEqual(await page.evaluate(() => window.playerEvents), events);
    const largeFrame = await frame.boundingBox();
    assert.equal(largeFrame.width, Math.min(480, width - 12));
    assert.ok(Math.abs(largeFrame.height - Math.max(200, largeFrame.width * 9 / 16)) < 1);
    const closeBox = await page.locator('#video-close').boundingBox();
    assert.ok(closeBox.y + closeBox.height <= largeFrame.y, 'controls must not cover the player');
    await page.locator('#video-minimize').click();
    const smallFrame = await frame.boundingBox();
    assert.equal(smallFrame.width, width === 320 ? 200 : 356);
    assert.ok(Math.abs(smallFrame.height - Math.max(200, smallFrame.width * 9 / 16)) < 1);
    assert.equal(await page.locator('#video-minimize').isDisabled(), true);
    assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
    assert.equal(await frame.evaluate((element) => element === window.originalPlayerFrame), true);
    await page.locator('#video-expand').click();
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
    await toggle.click();
    await page.locator('#video-expand').click();
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
    await toggle.click();
    await page.locator('#video-close').click();
    assert.equal(await pane.evaluate((element) => element.hidden && element.inert), true);
    assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 2);
    assert.equal(await page.evaluate(() => ytPlayer.getCurrentTime()), 42);
    await page.locator('.transport-btn[data-action="play"]').click();
    assert.equal(await pane.evaluate((element) => !element.hidden && !element.inert), true);
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
    assert.equal(await page.evaluate(() => ytPlayer.getCurrentTime()), 42);
  }
  assert.equal(await page.evaluate(() => window.playerOptions.playerVars.controls), 1);
  await page.getByRole('button', { name: 'DJ', exact: true }).click();
  await page.locator('.pf-pause').click();
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 2);
  await toggle.press('Space');
  await toggle.press('Space');
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 2);
});

for (const browserType of [chromium, firefox]) test(`skinned controls keep the YouTube player visible in ${browserType.name()}`, async (t) => {
  const { page } = await setup(t, undefined, { browserType });
  await page.setViewportSize({ width: 1000, height: 900 });
  await openVideo(page, 'aaaaaaaaaaa');
  const skin = zipSync({ 'pledit.txt': strToU8('[Text]\nNormalBG=#123456\n') });
  await page.locator('#skin-file').setInputFiles({ name: 'test.wsz', mimeType: 'application/zip', buffer: Buffer.from(skin) });
  await page.waitForFunction(() => document.documentElement.classList.contains('skin-active'));
  await page.locator('#skin-menu-toggle').click();
  const menu = await page.locator('#skin-menu').boundingBox();
  const video = await page.locator('#video-window').boundingBox();
  assert.ok(menu.x + menu.width <= video.x || menu.x >= video.x + video.width
    || menu.y + menu.height <= video.y || menu.y >= video.y + video.height);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  await page.locator('#btn-video').click();
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  assert.equal(await page.locator('#video-window').evaluate((element) => element.classList.contains('video-floating')), true);
});

test('skinned visualizer can enter and leave fullscreen', async (t) => {
  const { page } = await setup(t, () => {
    let handle;
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        setCaptureHandleConfig(config) { handle = config.handle; },
        async getDisplayMedia() {
          const context = new AudioContext();
          const [audio] = context.createMediaStreamDestination().stream.getAudioTracks();
          const video = { stop() {}, getCaptureHandle: () => ({ handle }) };
          return { getAudioTracks: () => [audio], getVideoTracks: () => [video], getTracks: () => [audio, video] };
        },
      },
    });
  });
  const skin = zipSync({ 'pledit.txt': strToU8('[Text]\nNormalBG=#123456\n') });
  await page.locator('#skin-file').setInputFiles({ name: 'test.wsz', mimeType: 'application/zip', buffer: Buffer.from(skin) });
  await page.waitForFunction(() => document.documentElement.classList.contains('skin-active'));
  await page.locator('#skin-menu-toggle').click();
  await page.locator('#live-level-share').click();
  await page.locator('#visualizer-fullscreen').click();
  await page.waitForFunction(() => document.fullscreenElement === document.querySelector('.winamp-container'));
  const spectrum = await page.locator('#live-spectrum').boundingBox();
  assert.ok(spectrum.width > 275 && spectrum.height > 116);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.fullscreenElement === null);
  assert.deepEqual(await page.locator('.main-window').evaluate((el) => {
    const { width, height } = el.getBoundingClientRect();
    return { width, height };
  }), { width: 275, height: 116 });
});

test('the floating video moves by its surrounding title bar without intercepting the player', async (t) => {
  const { page } = await setup(t);
  await page.setViewportSize({ width: 800, height: 800 });
  await openVideo(page, 'aaaaaaaaaaa');
  await page.locator('#btn-video').click();
  const pane = page.locator('#video-window');
  const title = page.locator('#video-floating-title');
  const frame = page.locator('#yt-player');
  const start = await pane.boundingBox();
  const titleBox = await title.boundingBox();
  await page.mouse.move(titleBox.x + 30, titleBox.y + 12);
  await page.mouse.down();
  await page.mouse.move(20, titleBox.y + 80);
  await page.mouse.up();
  const moved = await pane.boundingBox();
  assert.ok(moved.x < start.x - 100);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  await title.focus();
  await page.keyboard.press('ArrowRight');
  assert.equal((await pane.boundingBox()).x, moved.x + 10);
  const frameBox = await frame.boundingBox();
  assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id,
    { x: frameBox.x + 10, y: frameBox.y + 10 }), 'yt-player');
  await page.setViewportSize({ width: 320, height: 300 });
  await page.waitForFunction(() => {
    const rect = document.querySelector('#video-window').getBoundingClientRect();
    return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight;
  });
  const resized = await pane.boundingBox();
  assert.ok(resized.x >= 0 && resized.x + resized.width <= 320);
  assert.ok(resized.y >= 0 && resized.y + resized.height <= 300);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
});

for (const browserType of [chromium, firefox]) test(`floating video resizes without interrupting playback in ${browserType.name()}`, async (t) => {
  const { page } = await setup(t, undefined, { browserType });
  await page.setViewportSize({ width: 1000, height: 800 });
  await openVideo(page, 'aaaaaaaaaaa');
  await page.evaluate(() => {
    ytPlayer.position = 42;
    window.originalPlayerFrame = document.querySelector('#yt-player');
  });
  await page.locator('#btn-video').click();
  const pane = page.locator('#video-window');
  const frame = page.locator('#yt-player');
  const resize = page.getByRole('button', { name: 'Resize floating video player' });
  await page.evaluate(() => positionFloatingVideo(50, 50));
  const drag = async (dx, dy, edge = 'right') => {
    const box = await resize.boundingBox();
    const x = edge === 'right' ? box.x + box.width - 6 : box.x + 6;
    const y = edge === 'right' ? box.y + 6 : box.y + box.height - 6;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 4 });
    await page.mouse.up();
  };
  await drag(160, 90);
  let box = await frame.boundingBox();
  assert.ok(Math.abs(box.width - 640) < 1 && Math.abs(box.height - 360) < 1);
  assert.equal(await page.evaluate(() => playerVisible()), true);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  assert.equal(await page.evaluate(() => ytPlayer.getCurrentTime()), 42);
  assert.equal(await frame.evaluate((element) => element === window.originalPlayerFrame), true);
  const grip = await resize.boundingBox();
  assert.equal(grip.x + grip.width / 2, box.x + box.width, 'resize handle must align with the right edge');
  assert.equal(grip.y + grip.height / 2, box.y + box.height, 'resize handle must align with the bottom edge');
  assert.deepEqual(await pane.evaluate((element) => {
    const style = getComputedStyle(element);
    return { border: style.borderWidth, background: style.backgroundColor, shadow: style.boxShadow };
  }), { border: '0px', background: 'rgba(0, 0, 0, 0)', shadow: 'none' });
  const arrow = await resize.evaluate((element) => {
    const style = getComputedStyle(element, '::before');
    const transform = new DOMMatrix(style.transform);
    const tip = new DOMPoint(1, -1).matrixTransform(transform);
    return { x: tip.x, y: tip.y, width: style.width, height: style.height,
      right: style.right, bottom: style.bottom, border: style.borderRightWidth };
  });
  assert.deepEqual(arrow, { x: 1, y: 1, width: '9px', height: '9px',
    right: '10px', bottom: '10px', border: '2px' }, 'resize arrow must outline the bottom-right corner');
  assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id,
    { x: box.x + 10, y: box.y + 10 }), 'yt-player');
  assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id,
    { x: box.x + box.width - 1, y: box.y + box.height - 1 }), 'yt-player');
  assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id,
    { x: box.x + box.width + 1, y: box.y + box.height - 3 }), 'video-resize');
  assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id,
    { x: box.x + box.width - 3, y: box.y + box.height + 1 }), 'video-resize');
  assert.equal(await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest('#video-window')),
    { x: box.x + 10, y: box.y + box.height + 6 }), false);

  await page.evaluate(() => positionFloatingVideo(0, 50));
  await drag(350, 190, 'bottom');
  box = await frame.boundingBox();
  assert.equal(box.width, 988);
  assert.ok(Math.abs(box.height - 988 * 9 / 16) < 1);
  await page.evaluate(() => positionFloatingVideo(10000, 10000));
  const edgeGrip = await resize.boundingBox();
  assert.ok(edgeGrip.x >= 0 && edgeGrip.y >= 0 && edgeGrip.x + edgeGrip.width <= 1000 && edgeGrip.y + edgeGrip.height <= 800);
  assert.equal(await page.evaluate(() => playerVisible()), true);
  await drag(-900, -600);
  box = await frame.boundingBox();
  assert.equal(box.width, 356);
  assert.ok(box.height >= 200 && Math.abs(box.height - 356 * 9 / 16) < 1);
  assert.equal(await page.locator('#video-minimize').isDisabled(), true);
  await page.keyboard.press('Tab');
  await resize.focus();
  assert.equal(await resize.evaluate((element) => getComputedStyle(element, '::before').borderRightColor), 'rgb(255, 255, 255)');
  await page.keyboard.press('ArrowRight');
  assert.equal((await frame.boundingBox()).width, 366);
  assert.equal(await page.locator('#video-minimize').isDisabled(), false);
  await page.locator('#video-minimize').press('Enter');
  assert.equal((await frame.boundingBox()).width, 356);
  await resize.focus();
  await page.keyboard.press('Shift+ArrowRight');
  assert.equal((await frame.boundingBox()).width, 406);
  await page.setViewportSize({ width: 220, height: 250 });
  await page.waitForFunction(() => {
    const rect = document.querySelector('#video-window').getBoundingClientRect();
    return rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;
  });
  box = await frame.boundingBox();
  const outer = await pane.boundingBox();
  assert.ok(box.width >= 200 && box.height >= 200);
  assert.ok(outer.x >= 0 && outer.y >= 0 && outer.x + outer.width <= 220 && outer.y + outer.height <= 250);
  assert.equal(await page.evaluate(() => playerVisible()), true);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  await page.locator('#video-minimize').click();
  box = await frame.boundingBox();
  assert.deepEqual({ width: box.width, height: box.height }, { width: 200, height: 200 });
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.waitForFunction(() => document.querySelector('#yt-player').getBoundingClientRect().width === 356);
  assert.ok((await frame.boundingBox()).height >= 200);
  await page.setViewportSize({ width: 220, height: 226 });
  await page.waitForFunction(() => {
    const rect = document.querySelector('#video-window').getBoundingClientRect();
    return rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;
  });
  box = await frame.boundingBox();
  assert.ok(box.width >= 200 && box.height >= 200);
  const narrowGrip = await resize.boundingBox();
  assert.ok(narrowGrip.y + narrowGrip.height <= box.y, 'small-window resize grip must not cover the player');
  assert.equal(await page.evaluate(() => playerVisible()), true);
  await page.setViewportSize({ width: 200, height: 600 });
  await page.waitForFunction(() => document.querySelector('#yt-player').getBoundingClientRect().width === 200);
  box = await frame.boundingBox();
  const narrowWidthGrip = await resize.boundingBox();
  assert.equal(box.width, 200);
  assert.ok(narrowWidthGrip.y + narrowWidthGrip.height <= box.y, 'narrow-window resize grip must move to the title bar');
  await page.setViewportSize({ width: 220, height: 250 });
  await page.waitForFunction(() => document.querySelector('#video-window').getBoundingClientRect().width <= 220);
  await page.locator('#video-expand').click();
  assert.equal(await resize.isHidden(), true);
  await page.locator('#btn-video').click();
  assert.equal((await frame.boundingBox()).width, 208);
  await page.locator('#video-close').click();
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 2);
});

test('web playback pauses when the player is not visible and dialogs never cover it', async (t) => {
  const { page } = await setup(t);
  await openVideo(page, 'aaaaaaaaaaa');
  await page.evaluate(() => {
    window.originalPlayerFrame = document.querySelector('#yt-player');
    window.scrollTo(0, 0);
  });
  await page.waitForFunction(() => document.querySelector('#video-window').classList.contains('video-floating'));
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 2);
  await page.evaluate(() => {
    playTrack(null, { videoId: 'bbbbbbbbbbb', title: 'Next', duration: '--:--' },
      undefined, { automatic: true });
  });
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 5);
  assert.deepEqual((await page.evaluate(() => window.playerEvents)).at(-1), ['cue', 'bbbbbbbbbbb']);
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 5);
  await page.evaluate(() => {
    ytPlayer.playVideo();
    showInputDialog('open');
  });
  assert.equal(await page.locator('#open-dialog').isVisible(), true);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 2);
  assert.equal(await page.locator('#video-window').evaluate((element) => element.hidden && element.inert), true);
  await page.getByRole('button', { name: 'CANCEL', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('#video-window').hidden);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 2);
  assert.equal(await page.locator('#yt-player').evaluate((element) => element === window.originalPlayerFrame), true);
  await page.evaluate(() => showInputDialog('open'));
  await page.getByLabel('VIDEO URL OR ID').fill('ccccccccccc');
  await page.getByRole('button', { name: 'OPEN', exact: true }).click();
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  assert.equal(await page.evaluate(() => ytPlayer.getVideoData().video_id), 'ccccccccccc');
});

test('floating video and app menus do not overlap', async (t) => {
  const { page } = await setup(t);
  await page.setViewportSize({ width: 800, height: 800 });
  await openVideo(page, 'aaaaaaaaaaa');
  await page.evaluate(() => {
    document.querySelector('#btn-video').click();
    ytPlayer.playVideo();
    positionFloatingVideo(300, 200);
    openSpectrumSettings(400, 250);
  });
  assert.equal(await page.locator('#spectrum-settings').isVisible(), true);
  const boxes = await Promise.all([
    page.locator('#video-window').boundingBox(),
    page.locator('#spectrum-settings').boundingBox(),
  ]);
  const [video, menu] = boxes;
  assert.ok(menu.x + menu.width <= video.x || menu.x >= video.x + video.width
    || menu.y + menu.height <= video.y || menu.y >= video.y + video.height);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  await page.evaluate(() => closeSpectrumSettings());
  await page.locator('#video-minimize').click();
  await page.setViewportSize({ width: 320, height: 226 });
  await page.waitForFunction(() => {
    const rect = document.querySelector('#video-window').getBoundingClientRect();
    return rect.right <= innerWidth && rect.bottom <= innerHeight;
  });
  await page.evaluate(() => openSpectrumSettings(100, 100));
  assert.equal(await page.locator('#spectrum-settings').isHidden(), true);
  assert.match(await page.locator('#playback-warning').textContent(), /move or minimize/i);
});

test('native video playback changes update the main player and visualizer controls', async (t) => {
  const { page } = await setup(t);
  await openVideo(page, 'aaaaaaaaaaa');
  for (const [state, label] of [[1, 'Pause'], [2, 'Play'], [1, 'Pause']]) {
    await page.evaluate((state) => {
      ytPlayer.state = state;
      window.playerOptions.events.onStateChange({ data: state });
    }, state);
    assert.equal(await page.locator('.transport-btn[data-action="play"]').getAttribute('aria-label'), label);
    assert.equal(await page.locator('#visualizer-play').getAttribute('aria-label'), `${label} from visualizer`);
    assert.equal(await page.locator('.pf-pause').getAttribute('aria-pressed'), String(state === 2));
    assert.equal(await page.locator('#video-window').evaluate((pane) => pane.hidden), false);
  }
});

test('a late playback event or automatic next track cannot play while VID is hidden', async (t) => {
  const { page } = await setup(t);
  await openVideo(page, 'aaaaaaaaaaa');
  await page.locator('#btn-video').click();
  await page.locator('#video-close').click();
  await page.evaluate(() => {
    ytPlayer.state = 1;
    window.playerOptions.events.onStateChange({ data: 1 });
  });
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 2);
  await page.evaluate(() => playTrack(null, { videoId: 'bbbbbbbbbbb', title: 'Next', duration: '--:--' },
    undefined, { automatic: true }));
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 5);
  assert.deepEqual((await page.evaluate(() => window.playerEvents)).at(-1), ['cue', 'bbbbbbbbbbb']);
  assert.equal(await page.locator('#video-window').evaluate((element) => element.hidden), true);
});

test('optional panes minimize independently and reopen from the main player', { timeout: 20000 }, async (t) => {
  const { page } = await setup(t);
  assert.equal(await page.getByRole('button', { name: 'YT', exact: true }).getAttribute('data-tooltip'), 'YouTube (below)');
  const panes = [
    ['btn-hist', 'history-window', 'Collapse listening history panel'],
    ['btn-vid', 'videos-window', 'Collapse videos panel'],
    ['btn-pl', 'playlist-window', 'Collapse playlist panel'],
    ['btn-pf', 'pitchfork-window', 'Collapse Pitchfork panel'],
  ];
  assert.equal(await page.locator('.main-window').getByRole('button', { name: /Collapse .* panel/ }).count(), 0);
  for (const [toggleId] of panes) await page.locator(`#${toggleId}`).click();
  for (const [toggleId, paneId, label] of panes) {
    const toggle = page.locator(`#${toggleId}`);
    const pane = page.locator(`#${paneId}`);
    const title = pane.locator('.title-bar');
    const minimize = title.getByRole('button', { name: label });
    const titleBox = await title.boundingBox();
    const buttonBox = await minimize.boundingBox();
    assert.ok(titleBox.x + titleBox.width - (buttonBox.x + buttonBox.width) <= 5);
    await minimize.press('Enter');
    assert.equal(await pane.isHidden(), true);
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
    assert.equal(await toggle.evaluate((button) => button === document.activeElement), true);
    for (const [, otherId] of panes) {
      if (otherId !== paneId) assert.equal(await page.locator(`#${otherId}`).isVisible(), true);
    }
    await toggle.press('Enter');
    assert.equal(await pane.isVisible(), true);
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  }
});

for (const [name, browserType] of [['Chromium', chromium], ['Firefox', firefox]]) {
  for (const query of ['dwDQAdNgyCA', 'video=dwDQAdNgyCA']) {
    test(`shared video ${query} is ready for Space or Play when autoplay is blocked (${name})`, async (t) => {
      const saved = { videoId: 'aaaaaaaaaaa', title: 'Earlier video', duration: '3:00', local: false };
      const { page } = await setup(t, () => {
        window.blockAutoplay = true;
        localStorage.setItem('eraudio:last-played', JSON.stringify({
          videoId: 'aaaaaaaaaaa', title: 'Earlier video', duration: '3:00', local: false,
        }));
      }, { browserType, siteRoot: true, initialPath: `/?${query}` });
      await page.waitForFunction(() => window.playerEvents.some(([event]) => event === 'blocked'));
      await page.locator('#playback-warning').waitFor({ state: 'visible' });
      assert.equal(new URL(page.url()).pathname, '/eraudio/');
      assert.equal(new URL(page.url()).search, `?${query}`);
      assert.match(await page.locator('#playback-warning').textContent(), /press play or space/i);
      assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('eraudio:last-played'))), saved);
      assert.equal(await page.evaluate(() => favoriteLists[0].tracks.some((track) => track.videoId === 'dwDQAdNgyCA')), false);
      assert.equal(await page.evaluate(() => ytPlayer.videoId), 'dwDQAdNgyCA');
      await page.keyboard.press('Space');
      assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
      assert.equal(await page.evaluate(() => ytPlayer.videoId), 'dwDQAdNgyCA');

      await page.reload();
      await page.waitForFunction(() => window.playerEvents.some(([event]) => event === 'blocked'));
      await page.getByRole('button', { name: 'Play', exact: true }).click();
      assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
      assert.equal(await page.evaluate(() => ytPlayer.videoId), 'dwDQAdNgyCA');
    });
  }
}

test('shared video attempts playback when visible and accepts ordinary tracking parameters', async (t) => {
  const { page } = await setup(t, undefined, { siteRoot: true, initialPath: '/eraudio/?dwDQAdNgyCA&utm_source=share' });
  await page.waitForFunction(() => window.playerEvents.length > 0);
  assert.deepEqual(await page.evaluate(() => window.playerEvents), [['play', 'dwDQAdNgyCA']]);
  assert.equal(await page.evaluate(() => playerVisible()), true);
  await page.goto(new URL('/eraudio/?_A9-aaaabbb', page.url()).href);
  await page.waitForFunction(() => ytReady && window.playerEvents.length > 0);
  assert.deepEqual(await page.evaluate(() => window.playerEvents), [['play', '_A9-aaaabbb']]);
  await page.goto(new URL('/eraudio/?utm_source=share&video=dwDQAdNgyCA', page.url()).href);
  await page.waitForFunction(() => ytReady && window.playerEvents.length > 0);
  assert.deepEqual(await page.evaluate(() => window.playerEvents), [['play', 'dwDQAdNgyCA']]);
});

for (const [name, browserType] of [['Chromium', chromium], ['Firefox', firefox]]) {
test(`Open Audio accepts ErAudio links with their positions and autoplay settings (${name})`, async (t) => {
  const { page } = await setup(t, undefined, { browserType });
  const state = () => page.evaluate(() => [ytPlayer.videoId, ytPlayer.position, ytPlayer.getPlayerState()]);

  await openVideo(page, 'https://eraudio.ericangleton.com/_B99UmnapV8?t=3019.857419s&autoplay=0');
  assert.deepEqual(await state(), ['_B99UmnapV8', 3019.857419, 5]);
  await page.evaluate(() => { ytPlayer.getCurrentTime = () => 0; });
  await page.waitForTimeout(300);
  assert.equal(await page.locator('#time-display').textContent(), '50:19');
  assert.equal(await page.locator('#scrubber').getAttribute('aria-valuetext'), '50:19.857');
  await page.keyboard.press('Space');
  assert.deepEqual(await state(), ['_B99UmnapV8', 3019.857419, 1]);
  await page.evaluate(() => { delete ytPlayer.getCurrentTime; });

  await page.locator('.transport-btn.play').click({ button: 'right' });
  assert.equal(await page.evaluate(() => autoplayEnabled), false);
  await openVideo(page, 'https://ericangleton.com/eraudio/?video=_B99UmnapV8&t=3019.857419s');
  assert.deepEqual(await state(), ['_B99UmnapV8', 3019.857419, 5]);
  await openVideo(page, 'https://ericangleton.com/eraudio/?video=_B99UmnapV8&t=50:19&autoplay=1');
  assert.deepEqual(await state(), ['_B99UmnapV8', 3019, 1]);
  assert.equal(await page.evaluate(() => autoplayEnabled), false, 'a link does not change the local setting');
  await openVideo(page, 'https://ericangleton.com/?_B99UmnapV8&t=1e-7s');
  assert.deepEqual(await state(), ['_B99UmnapV8', 1e-7, 5]);
  await openVideo(page, 'https://ericangleton.com/_B99UmnapV8?t=0s&autoplay=1');
  assert.deepEqual(await state(), ['_B99UmnapV8', 0, 1]);
  await openVideo(page, 'https://www.youtube.com/watch?v=aaaaaaaaaaa');
  assert.deepEqual(await state(), ['aaaaaaaaaaa', 0, 1], 'YouTube links retain their existing behavior');
});
}

test('Open Audio reports malformed ErAudio links without changing playback', async (t) => {
  const { page } = await setup(t);
  await openVideo(page, 'aaaaaaaaaaa');
  for (const [link, error] of [
    ['https://eraudio.ericangleton.com/bad', /video id/i],
    ['https://ericangleton.com/eraudio/?video=bbbbbbbbbbb&video=ccccccccccc', /exactly one.*video id/i],
    ['https://eraudio.ericangleton.com/bbbbbbbbbbb?t=1:60', /timestamp/i],
    ['https://eraudio.ericangleton.com/bbbbbbbbbbb?t=1s&t=2s', /timestamp/i],
    ['https://eraudio.ericangleton.com/bbbbbbbbbbb?autoplay=2', /autoplay/i],
    ['https://eraudio.ericangleton.com/bbbbbbbbbbb?autoplay=0&autoplay=1', /autoplay/i],
    ['https://eraudio.ericangleton.com.example.test/bbbbbbbbbbb', /eraudio.*youtube/i],
  ]) {
    await page.getByRole('button', { name: 'Open a YouTube URL, video ID, or local audio file' }).click();
    await page.getByLabel('VIDEO URL OR ID').fill(link);
    await page.getByRole('button', { name: 'OPEN', exact: true }).click();
    assert.match(await page.locator('#youtube-input-error').textContent(), error);
    assert.equal(await page.locator('#open-dialog').isVisible(), true);
    assert.equal(await page.evaluate(() => playingTrack.videoId), 'aaaaaaaaaaa');
    await page.getByRole('button', { name: 'CANCEL', exact: true }).click();
  }
});

test('ErAudio links retain their cue when opened before the YouTube player is ready', async (t) => {
  const { page } = await setup(t);
  await page.evaluate(() => { ytReady = false; });
  await openVideo(page, 'https://eraudio.ericangleton.com/bbbbbbbbbbb?t=50:19&autoplay=0');
  await page.evaluate(() => window.playerOptions.events.onReady());
  assert.deepEqual(await page.evaluate(() => [ytPlayer.videoId, ytPlayer.position, ytPlayer.getPlayerState()]),
    ['bbbbbbbbbbb', 3019, 5]);
  assert.equal(await page.locator('#time-display').textContent(), '50:19');
  await page.evaluate(() => { ytReady = false; });
  await openVideo(page, 'https://eraudio.ericangleton.com/ccccccccccc?t=123.5s&autoplay=1');
  await page.evaluate(() => window.playerOptions.events.onReady());
  assert.deepEqual(await page.evaluate(() => [ytPlayer.videoId, ytPlayer.position, ytPlayer.getPlayerState()]),
    ['ccccccccccc', 123.5, 1]);
});

test('adding an ErAudio link to Local Videos does not start the added video', async (t) => {
  const { page } = await setup(t);
  await openVideo(page, 'aaaaaaaaaaa');
  await page.getByRole('button', { name: 'YT', exact: true }).click();
  await page.getByRole('button', { name: '+ ADD URL', exact: true }).click();
  const previousState = await page.evaluate(() => ytPlayer.getPlayerState());
  await page.getByLabel('VIDEO URL OR ID').fill('https://eraudio.ericangleton.com/bbbbbbbbbbb?t=60s&autoplay=0');
  await page.getByRole('button', { name: 'OPEN', exact: true }).click();
  assert.equal(await page.evaluate(() => favoriteLists[0].tracks.some((track) => track.videoId === 'bbbbbbbbbbb')), true);
  assert.deepEqual(await page.evaluate(() => [ytPlayer.videoId, ytPlayer.getPlayerState()]), ['aaaaaaaaaaa', previousState]);
});

test('shared-link autoplay toggle persists and explicit links override the local default', async (t) => {
  const { page } = await setup(t);
  const play = page.locator('.transport-btn.play');
  const help = page.locator('#shared-link-autoplay-help');
  assert.equal(await play.evaluate((button) => button.classList.contains('autoplay-enabled')), true);
  assert.match(await help.textContent(), /autoplay on.*right-click/i);
  await play.click({ button: 'right' });
  assert.equal(await play.evaluate((button) => button.classList.contains('autoplay-enabled')), false);
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:shared-link-autoplay')), 'false');
  assert.match(await help.textContent(), /autoplay off/i);
  await page.goto(new URL('/?video=dwDQAdNgyCA&t=50:19', page.url()).href);
  await page.waitForFunction(() => window.playerEvents.length > 0);
  assert.deepEqual(await page.evaluate(() => window.playerEvents), [['cue', { videoId: 'dwDQAdNgyCA', startSeconds: 3019 }]]);
  assert.equal(await play.evaluate((button) => button.classList.contains('autoplay-enabled')), false);
  await page.goto(new URL('/?video=dwDQAdNgyCA&t=50:19&autoplay=1', page.url()).href);
  await page.waitForFunction(() => window.playerEvents.length > 0);
  assert.deepEqual(await page.evaluate(() => window.playerEvents), [['play', 'dwDQAdNgyCA']]);
  assert.equal(await page.evaluate(() => ytPlayer.position), 3019);
  await play.focus();
  await page.keyboard.press('Shift+F10');
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:shared-link-autoplay')), 'true');
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1, 'toggling does not change current playback');
  await page.goto(new URL('/?video=dwDQAdNgyCA&t=50:19&autoplay=0', page.url()).href);
  await page.waitForFunction(() => window.playerEvents.length > 0);
  assert.deepEqual(await page.evaluate(() => window.playerEvents), [['cue', { videoId: 'dwDQAdNgyCA', startSeconds: 3019 }]]);
  assert.equal(await play.evaluate((button) => button.classList.contains('autoplay-enabled')), true);
  await page.keyboard.press('Space');
  assert.deepEqual(await page.evaluate(() => [ytPlayer.videoId, ytPlayer.position, ytPlayer.getPlayerState()]),
    ['dwDQAdNgyCA', 3019, 1]);
  await page.evaluate(() => {
    const otherTab = document.createElement('iframe');
    document.body.append(otherTab);
    otherTab.contentWindow.localStorage.setItem('eraudio:shared-link-autoplay', 'false');
    otherTab.remove();
  });
  await page.waitForFunction(() => !document.querySelector('.transport-btn.play').classList.contains('autoplay-enabled'));
  assert.match(await help.textContent(), /autoplay off/i);
});

for (const [name, browserType] of [['Chromium', chromium], ['Firefox', firefox]]) {
test(`autoplay traces the active transport icon and respects reduced motion in ${name}`, async (t) => {
  const { page } = await setup(t, undefined, { browserType });
  const play = page.locator('.transport-btn.play');
  const playIcon = play.locator('.transport-icon-play');
  const pauseIcon = play.locator('.transport-icon-pause');
  const playTrace = playIcon.locator('.autoplay-trace');
  const pauseTrace = pauseIcon.locator('.autoplay-trace').first();
  assert.equal(await playIcon.evaluate((icon) => getComputedStyle(icon).display), 'inline');
  assert.equal(await pauseIcon.evaluate((icon) => getComputedStyle(icon).display), 'none');
  assert.equal(await playTrace.evaluate((trace) => getComputedStyle(trace).visibility), 'visible');
  await openVideo(page, 'aaaaaaaaaaa');
  await page.evaluate(() => onPlayerStateChange({ data: ytPlayer.getPlayerState() }));
  assert.equal(await playIcon.evaluate((icon) => getComputedStyle(icon).display), 'none');
  assert.equal(await pauseIcon.evaluate((icon) => getComputedStyle(icon).display), 'inline');
  assert.equal(await play.evaluate((button) => getComputedStyle(button).animationName), 'play-border-pulse');
  const style = () => pauseTrace.evaluate((trace) => {
    const computed = getComputedStyle(trace);
    return { animation: computed.animationName, offset: computed.strokeDashoffset, dasharray: computed.strokeDasharray };
  });
  const first = await style();
  assert.equal(first.animation, 'autoplay-trace');
  await page.waitForTimeout(150);
  assert.notEqual((await style()).offset, first.offset);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal((await style()).animation, 'none');
  assert.equal((await style()).dasharray, 'none');
  await play.focus();
  await page.keyboard.press('Shift+F10');
  assert.equal(await play.evaluate((button) => button.classList.contains('autoplay-enabled')), false);
  assert.equal(await pauseTrace.evaluate((trace) => getComputedStyle(trace).visibility), 'hidden');
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
});
}

test('shared-link autoplay reports when its setting cannot be saved', async (t) => {
  const { page } = await setup(t, () => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'eraudio:shared-link-autoplay') throw new Error('Storage unavailable');
      return original.call(this, key, value);
    };
  });
  const play = page.locator('.transport-btn.play');
  await play.click({ button: 'right' });
  assert.equal(await play.evaluate((button) => button.classList.contains('autoplay-enabled')), false);
  assert.match(await page.locator('#event-status').textContent(), /autoplay changed for this session.*could not be saved/i);
});

test('a shared video opened in a background tab is cued until the listener starts it', async (t) => {
  const { page } = await setup(t, () => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
  }, { siteRoot: true, initialPath: '/?dwDQAdNgyCA' });
  await page.waitForFunction(() => window.playerEvents.length > 0);
  assert.deepEqual(await page.evaluate(() => window.playerEvents), [['cue', 'dwDQAdNgyCA']]);
  await page.evaluate(() => { delete document.hidden; });
  await page.keyboard.press('Space');
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  assert.equal(await page.evaluate(() => ytPlayer.videoId), 'dwDQAdNgyCA');
});

test('shared video timestamps are used for playback, background cues, and blocked autoplay', async (t) => {
  for (const mode of ['playing', 'background', 'blocked']) {
    const { page } = await setup(t, () => {
      if (window.location.search.includes('mode=background')) {
        Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      }
      if (window.location.search.includes('mode=blocked')) window.blockAutoplay = true;
      localStorage.setItem('eraudio:last-played', JSON.stringify({
        videoId: 'aaaaaaaaaaa', title: 'Earlier video', duration: '3:00', local: false,
      }));
    }, { siteRoot: true, initialPath: `/eraudio/?video=dwDQAdNgyCA&t=60.123456789s&autoplay=1&mode=${mode}` });
    await page.waitForFunction(() => window.playerEvents.length > 0);
    assert.deepEqual(await page.evaluate(() => [ytPlayer.videoId, ytPlayer.position]), ['dwDQAdNgyCA', 60.123456789]);
    if (mode !== 'playing') {
      if (mode === 'background') await page.evaluate(() => { delete document.hidden; });
      await page.keyboard.press('Space');
      assert.deepEqual(await page.evaluate(() => [ytPlayer.videoId, ytPlayer.position, ytPlayer.getPlayerState()]),
        ['dwDQAdNgyCA', 60.123456789, 1]);
    }
  }
});

test('a shared link accepts zero and very small starting positions', async (t) => {
  const { page } = await setup(t, undefined, { siteRoot: true, initialPath: '/?dwDQAdNgyCA&t=0s' });
  await page.waitForFunction(() => window.playerEvents.length > 0);
  assert.deepEqual(await page.evaluate(() => [ytPlayer.videoId, ytPlayer.position]), ['dwDQAdNgyCA', 0]);
  await page.goto(new URL('/eraudio/?video=dwDQAdNgyCA&t=1e-7s', page.url()).href);
  await page.waitForFunction(() => window.playerEvents.length > 0);
  assert.deepEqual(await page.evaluate(() => [ytPlayer.videoId, ytPlayer.position]), ['dwDQAdNgyCA', 1e-7]);
});

test('shared MM:SS timestamps open at the requested position', async (t) => {
  const { page } = await setup(t, undefined, { siteRoot: true, initialPath: '/?dwDQAdNgyCA&t=50:19' });
  await page.waitForFunction(() => window.playerEvents.length > 0);
  assert.deepEqual(await page.evaluate(() => [ytPlayer.videoId, ytPlayer.position]), ['dwDQAdNgyCA', 3019]);
  for (const [time, seconds] of [['0:00', 0], ['125:01.5', 7501.5]]) {
    await page.goto(new URL(`/eraudio/?video=dwDQAdNgyCA&t=${time}`, page.url()).href);
    await page.waitForFunction(() => window.playerEvents.length > 0);
    assert.deepEqual(await page.evaluate(() => [ytPlayer.videoId, ytPlayer.position]), ['dwDQAdNgyCA', seconds]);
  }
});

test('a browser that also blocks Play directs the listener to the video', async (t) => {
  const { page } = await setup(t, () => {
    window.blockAutoplay = true;
    window.blockManualPlayback = true;
  }, { siteRoot: true, initialPath: '/?dwDQAdNgyCA' });
  await page.waitForFunction(() => window.playerEvents.length === 1);
  await page.keyboard.press('Space');
  await page.waitForFunction(() => window.playerEvents.length === 2);
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), -1);
  assert.match(await page.locator('#playback-warning').textContent(), /still blocked, click the video/i);
});

test('invalid shared IDs are reported while ordinary query parameters retain normal startup', async (t) => {
  const { page } = await setup(t, () => {
    localStorage.setItem('eraudio:last-played', JSON.stringify({
      videoId: 'aaaaaaaaaaa', title: 'Earlier video', duration: '3:00', local: false,
    }));
  }, { siteRoot: true, initialPath: '/?not-an-id' });
  await page.waitForFunction(() => window.playerEvents.length > 0);
  assert.deepEqual(await page.evaluate(() => window.playerEvents), [['cue', 'aaaaaaaaaaa']]);
  assert.match(await page.locator('#playback-warning').textContent(), /valid 11-character youtube video id/i);
  for (const query of ['video=', 'video=bad', 'video=dwDQAdNgyCA&video=aaaaaaaaaaa',
    'dwDQAdNgyCA&video=aaaaaaaaaaa']) {
    await page.goto(new URL(`/eraudio/?${query}`, page.url()).href);
    await page.waitForFunction(() => ytReady && window.playerEvents.length > 0);
    assert.deepEqual(await page.evaluate(() => window.playerEvents), [['cue', 'aaaaaaaaaaa']]);
    assert.match(await page.locator('#playback-warning').textContent(), /exactly one valid 11-character youtube video id/i);
  }
  for (const timestamp of ['-1s', '1.s', '.5s', '1e309s', '1e-999s', '1', '9007199254740992s', '1s&t=2s',
    '-1:00', '1:60', '1:5', '1:00:', '150119987579017:00', '1:00&t=2s']) {
    await page.goto(new URL(`/eraudio/?video=dwDQAdNgyCA&t=${timestamp}`, page.url()).href);
    await page.waitForFunction(() => ytReady && window.playerEvents.length > 0);
    assert.deepEqual(await page.evaluate(() => window.playerEvents), [['cue', 'aaaaaaaaaaa']]);
    assert.match(await page.locator('#playback-warning').textContent(), /timestamp.*seconds/i);
  }
  for (const autoplay of ['', 'true', '2', '1&autoplay=0']) {
    await page.goto(new URL(`/eraudio/?video=dwDQAdNgyCA&autoplay=${autoplay}`, page.url()).href);
    await page.waitForFunction(() => ytReady && window.playerEvents.length > 0);
    assert.deepEqual(await page.evaluate(() => window.playerEvents), [['cue', 'aaaaaaaaaaa']]);
    assert.match(await page.locator('#playback-warning').textContent(), /autoplay.*0 or 1/i);
  }
  await page.goto(new URL('/eraudio/?utm_source=share', page.url()).href);
  await page.waitForFunction(() => ytReady && window.playerEvents.length > 0);
  assert.deepEqual(await page.evaluate(() => window.playerEvents), [['cue', 'aaaaaaaaaaa']]);
  assert.equal(await page.locator('#playback-warning').isHidden(), true);
});

test('last played local video is selected and cued on reload, not an unplayed selection', { timeout: 20000 }, async (t) => {
  const { page } = await setup(t);
  assert.deepEqual(await page.evaluate(() => window.playerEvents), []);
  await page.getByRole('button', { name: 'YT', exact: true }).click();
  await openVideo(page, 'aaaaaaaaaaa');
  await page.waitForFunction(() => playingTrack?.title === 'Local video');
  await page.evaluate(() => onPlayerStateChange({ data: YT.PlayerState.PLAYING }));
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await page.getByRole('button', { name: '+ ADD URL' }).click();
  await page.getByLabel('VIDEO URL OR ID').fill('bbbbbbbbbbb');
  await page.getByRole('button', { name: 'OPEN', exact: true }).click();
  await page.locator('#playlist-list button').nth(1).click();
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 5);

  await page.reload();
  await page.waitForFunction(() => ytReady && window.playerEvents.length > 0);
  assert.deepEqual(await page.evaluate(() => window.playerEvents), [['cue', 'aaaaaaaaaaa']]);
  assert.match(await page.locator('#track-title').textContent(), /Local video/);
  await page.getByRole('button', { name: 'YT', exact: true }).click();
  const first = page.locator('#playlist-list button').first();
  assert.equal(await first.getAttribute('aria-pressed'), 'true');
  assert.equal(await first.evaluate((element) => element.classList.contains('active')), true);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  assert.equal(await page.evaluate(() => ytPlayer.videoId), 'aaaaaaaaaaa');
  await page.evaluate(() => onPlayerStateChange({ data: YT.PlayerState.PLAYING }));

  await first.click();
  await page.getByRole('button', { name: '- REMOVE' }).click();
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:last-played')), null);
  await page.reload();
  await page.waitForFunction(() => ytReady);
  assert.deepEqual(await page.evaluate(() => window.playerEvents), []);
});

test('last played playlist and history videos restore without adding them to Local Videos', { timeout: 20000 }, async (t) => {
  const { page } = await setup(t);
  await signIn(page);
  await page.getByRole('button', { name: 'YT', exact: true }).click();
  await page.locator('#playlist-select').selectOption('youtube:list-a');
  await page.waitForFunction(() => document.querySelectorAll('#playlist-list button').length === 3);
  await page.locator('#playlist-list button').nth(1).click();
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.evaluate(() => onPlayerStateChange({ data: YT.PlayerState.PLAYING }));
  await page.reload();
  await page.waitForFunction(() => ytReady && window.playerEvents.length > 0);
  assert.deepEqual(await page.evaluate(() => window.playerEvents), [['cue', 'bbbbbbbbbbb']]);
  assert.equal(await page.locator('#track-title').textContent(), 'Second A');
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('eraudio:added-tracks'))), []);

  await page.evaluate(() => {
    playHistoryEntry({ videoId: 'ccccccccccc', start: 5, title: 'History video' });
    onPlayerStateChange({ data: YT.PlayerState.PLAYING });
  });
  await page.reload();
  await page.waitForFunction(() => ytReady && window.playerEvents.length > 0);
  assert.deepEqual(await page.evaluate(() => window.playerEvents), [['cue', 'ccccccccccc']]);
  assert.equal(await page.locator('#track-title').textContent(), 'History video');
});

test('invalid last played data is reported without preventing normal playback', { timeout: 20000 }, async (t) => {
  const { page } = await setup(t);
  await page.evaluate(() => localStorage.setItem('eraudio:last-played', '{bad json'));
  await page.reload();
  await page.waitForFunction(() => ytReady);
  assert.deepEqual(await page.evaluate(() => window.playerEvents), []);
  assert.match(await page.locator('#event-status').textContent(), /Could not restore the last played video/);
  await openVideo(page, 'aaaaaaaaaaa');
  await page.evaluate(() => onPlayerStateChange({ data: YT.PlayerState.PLAYING }));
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('eraudio:last-played')).videoId), 'aaaaaaaaaaa');
});

test('play and cue requests before the player is ready retain their intended behavior', { timeout: 20000 }, async (t) => {
  const { page } = await setup(t);
  const events = await page.evaluate(async () => {
    const list = favoriteLists[0];
    list.tracks.push(
      { videoId: 'aaaaaaaaaaa', title: 'First', duration: '--:--' },
      { videoId: 'bbbbbbbbbbb', title: 'Second', duration: '--:--' },
    );
    ytReady = false;
    playTrack(list, list.tracks[0]);
    window.onYouTubeIframeAPIReady();
    await new Promise((resolve) => setTimeout(resolve, 0));
    ytReady = false;
    loadTrackIntoPlayer(list, list.tracks[1]);
    window.onYouTubeIframeAPIReady();
    await new Promise((resolve) => setTimeout(resolve, 0));
    return window.playerEvents;
  });
  assert.deepEqual(events, [['play', 'aaaaaaaaaaa'], ['cue', 'bbbbbbbbbbb']]);
});

test('last played storage failures are reported without interrupting playback', { timeout: 20000 }, async (t) => {
  const { page } = await setup(t);
  await openVideo(page, 'aaaaaaaaaaa');
  await page.waitForFunction(() => playerVisible());
  await page.waitForFunction(() => playingTrack?.title === 'Local video');
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'eraudio:last-played') throw new Error('Storage unavailable');
      return setItem.call(this, key, value);
    };
    onPlayerStateChange({ data: YT.PlayerState.PLAYING });
  });
  assert.equal(await page.evaluate(() => ytPlayer.getPlayerState()), 1);
  assert.match(await page.locator('#event-status').textContent(), /Could not save the last played video/);
});

test('playlist help toggles guidance while important statuses remain visible', { timeout: 20000 }, async (t) => {
  const { page } = await setup(t);
  await page.getByRole('button', { name: 'YT', exact: true }).click();
  const help = page.locator('#playlist-help-button');
  const status = page.locator('#playlist-status');
  const sortStatus = page.locator('#playlist-sort-status');
  assert.equal(await status.isHidden(), true);
  assert.equal(await help.getAttribute('aria-expanded'), 'false');
  await help.focus();
  await page.keyboard.press('Enter');
  assert.equal(await status.isVisible(), true);
  assert.equal(await help.getAttribute('aria-expanded'), 'true');
  await page.keyboard.press('Enter');
  assert.equal(await status.isHidden(), true);

  await signIn(page);
  await page.locator('#playlist-select').selectOption('youtube:list-b');
  await page.waitForFunction(() => document.querySelector('#playlist-sort-status').textContent.includes('Display only'));
  assert.equal(await status.isHidden(), true);
  assert.equal(await sortStatus.isHidden(), true);
  await help.click();
  assert.equal(await status.isVisible(), true);
  assert.equal(await sortStatus.isVisible(), true);
  await help.click();
  await page.locator('#playlist-select').selectOption('youtube:fail');
  await page.waitForFunction(() => document.querySelector('#playlist-status').textContent.includes('Could not load playlist'));
  assert.equal(await status.isVisible(), true);
  assert.equal(await help.getAttribute('aria-expanded'), 'false');
});

test('YouTube playlists are read-only views and preserve the local list and playing queue', { timeout: 20000 }, async (t) => {
  const { page, requests } = await setup(t);
  const select = page.locator('#playlist-select');
  await page.getByRole('button', { name: 'YT', exact: true }).click();
  assert.deepEqual(await select.locator('option').allTextContents(), ['Local Videos']);
  await openVideo(page, 'lllllllllll');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('eraudio:added-tracks'))[0]?.title === 'Local video');
  const saved = await page.evaluate(() => localStorage.getItem('eraudio:added-tracks'));
  await signIn(page);
  assert.deepEqual(await select.locator('option').allTextContents(),
    ['Local Videos', 'Empty playlist', 'Playlist A', 'Playlist B', 'Slow playlist', 'Unavailable']);
  const eventsBefore = await page.evaluate(() => window.playerEvents.length);
  await select.selectOption('youtube:list-a');
  await page.waitForFunction(() => document.querySelector('#playlist-status').textContent.includes('1 unavailable item omitted'));
  assert.deepEqual(await page.locator('#playlist-list .playlist-track-title').allTextContents(),
    ['1. First A', '2. Second A', '3. A again']);
  assert.equal(await page.evaluate(() => window.playerEvents.length), eventsBefore);
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:added-tracks')), saved);
  assert.equal(await page.locator('[data-action="add-url"]').isDisabled(), true);
  assert.equal(await page.locator('[data-action="remove-track"]').isDisabled(), true);
  await page.locator('#playlist-list button').first().click({ button: 'right' });
  assert.equal(await page.getByRole('menuitem', { name: 'REMOVE FROM VIDEOS', includeHidden: true }).isHidden(), true);
  await page.keyboard.press('Escape');
  await page.locator('#playlist-list button').first().click();
  await select.selectOption('favorites');
  assert.equal(await page.locator('#playlist-list button').count(), 1);
  assert.equal(await page.locator('[data-action="add-url"]').isEnabled(), true);
  await page.getByRole('button', { name: 'Next track' }).click();
  assert.deepEqual((await page.evaluate(() => window.playerEvents)).slice(-2),
    [['play', 'aaaaaaaaaaa'], ['play', 'bbbbbbbbbbb']]);
  await select.selectOption('youtube:list-a');
  await page.waitForFunction(() => document.querySelector('#playlist-list')?.children.length === 3);
  assert.equal(await page.locator('#playlist-list button').nth(1).evaluate((element) => element.classList.contains('active')), true);
  await openVideo(page, 'mmmmmmmmmmm');
  assert.equal(await select.inputValue(), 'favorites');
  assert.equal(await page.locator('#playlist-list button').count(), 2);
  await page.reload();
  await page.getByRole('button', { name: 'YT', exact: true }).click();
  assert.deepEqual(await page.locator('#playlist-list button').evaluateAll((buttons) => buttons.map((button) => button.dataset.videoId)),
    ['lllllllllll', 'mmmmmmmmmmm']);
  assert.ok(requests.some((request) => request.path === 'playlists' && request.params.pageToken === 'catalog-next'));
  assert.ok(requests.some((request) => request.path === 'playlistItems' && request.params.pageToken === 'items-next'));
  assert.ok(requests.filter((request) => request.path === 'playlistItems').every((request) => request.authorization === 'Bearer test-token'));
});

test('playlist durations are fetched in deduplicated batches without starting playback', { timeout: 20000 }, async (t) => {
  const { page } = await setup(t);
  const ids = Array.from({ length: 101 }, (_, index) => String(index).padStart(11, '0'));
  const batches = [];
  await page.route('**/youtube/v3/playlistItems?*', (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('playlistId') !== 'list-a') return route.fallback();
    const offset = Number(url.searchParams.get('pageToken') || 0);
    const entries = ids.slice(offset, offset + 50).map((id) => item(`item-${id}`, id, `Video ${Number(id)}`));
    if (offset === 100) entries.push(item('duplicate', ids[0], 'Duplicate'));
    return route.fulfill({ json: { items: entries, ...(offset < 100 ? { nextPageToken: String(offset + 50) } : {}) } });
  });
  await page.route('**/youtube/v3/videos?*', (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('part') !== 'contentDetails') return route.fallback();
    const batch = url.searchParams.get('id').split(',');
    batches.push(batch);
    assert.equal(route.request().headers().authorization, 'Bearer test-token');
    return route.fulfill({ json: { items: batch.filter((id) => id !== ids[100]).map((id) => ({
      id, contentDetails: { duration: id === ids[0] ? 'PT1H2M3S'
        : id === ids[2] ? 'invalid' : id === ids[3] ? 'PT0S' : 'PT2M' },
    })) } });
  });
  await signIn(page);
  await page.getByRole('button', { name: 'YT', exact: true }).click();
  const eventsBefore = await page.evaluate(() => window.playerEvents.length);
  await page.locator('#playlist-select').selectOption('youtube:list-a');
  await page.waitForFunction(() => document.querySelectorAll('#playlist-list .playlist-metric').length === 102
    && document.querySelectorAll('#playlist-list .playlist-metric')[99]?.textContent === '02:00');
  while (batches.length < 3) await page.waitForTimeout(20);
  const durations = page.locator('#playlist-list .playlist-metric');
  assert.equal(await durations.nth(0).textContent(), '62:03');
  assert.equal(await durations.nth(1).textContent(), '02:00');
  assert.equal(await durations.nth(2).textContent(), '--:--');
  assert.equal(await durations.nth(3).textContent(), '--:--');
  assert.equal(await durations.nth(100).textContent(), '--:--');
  assert.equal(await durations.nth(101).textContent(), '62:03');
  assert.deepEqual(batches.map((batch) => batch.length), [50, 50, 1]);
  assert.deepEqual(batches.flat(), ids);
  assert.equal(await page.evaluate(() => window.playerEvents.length), eventsBefore);
});

test('duration lookup failures leave the playlist usable and report the error', async (t) => {
  const { page } = await setup(t);
  await page.route('**/youtube/v3/videos?*', (route) => {
    if (new URL(route.request().url()).searchParams.get('part') !== 'contentDetails') return route.fallback();
    return route.fulfill({ status: 503, json: { error: 'unavailable' } });
  });
  await signIn(page);
  await page.getByRole('button', { name: 'YT', exact: true }).click();
  await page.locator('#playlist-select').selectOption('youtube:list-a');
  await page.waitForFunction(() => document.querySelector('#playlist-status').textContent.includes('Could not load all video durations'));
  assert.equal(await page.locator('#playlist-list button').count(), 3);
  assert.equal(await page.locator('#playlist-status').isVisible(), true);
  assert.match(await page.locator('#playlist-status').textContent(), /1 unavailable item omitted/);
  assert.equal(await page.locator('#playlist-list .playlist-metric').first().textContent(), '--:--');
  await page.locator('#playlist-list button').first().click();
  assert.equal(await page.evaluate(() => playingTrack.videoId), 'aaaaaaaaaaa');
});

test('a later duration batch failure preserves earlier results', async (t) => {
  const { page } = await setup(t);
  const ids = Array.from({ length: 51 }, (_, index) => String(index).padStart(11, '0'));
  let batch = 0;
  await page.route('**/youtube/v3/playlistItems?*', (route) => {
    if (new URL(route.request().url()).searchParams.get('playlistId') !== 'list-a') return route.fallback();
    return route.fulfill({ json: { items: ids.map((id) => item(`item-${id}`, id, `Video ${Number(id)}`)) } });
  });
  await page.route('**/youtube/v3/videos?*', (route) => {
    if (new URL(route.request().url()).searchParams.get('part') !== 'contentDetails') return route.fallback();
    if (++batch === 2) return route.fulfill({ status: 503, json: { error: 'unavailable' } });
    return route.fulfill({ json: { items: [{ id: ids[0], contentDetails: { duration: 'PT3M' } }] } });
  });
  await signIn(page);
  await page.getByRole('button', { name: 'YT', exact: true }).click();
  await page.locator('#playlist-select').selectOption('youtube:list-a');
  await page.waitForFunction(() => document.querySelector('#playlist-status').textContent.includes('Could not load all video durations'));
  const durations = page.locator('#playlist-list .playlist-metric');
  assert.equal(await durations.first().textContent(), '03:00');
  assert.equal(await durations.last().textContent(), '--:--');
  assert.equal(batch, 2);
});

test('playlist durations load in Firefox without overwriting a playing duration', { timeout: 30000 }, async (t) => {
  const { page } = await setup(t, null, { browserType: firefox });
  let release;
  let requested;
  const gate = new Promise((resolve) => { release = resolve; });
  const requestStarted = new Promise((resolve) => { requested = resolve; });
  t.after(() => release());
  await page.route('**/youtube/v3/videos?*', async (route) => {
    if (new URL(route.request().url()).searchParams.get('part') !== 'contentDetails') return route.fallback();
    requested();
    await gate;
    return route.fulfill({ json: { items: [
      { id: 'aaaaaaaaaaa', contentDetails: { duration: 'PT5M' } },
      { id: 'bbbbbbbbbbb', contentDetails: { duration: 'PT2M' } },
    ] } });
  });
  await signIn(page);
  await page.getByRole('button', { name: 'YT', exact: true }).click();
  await page.locator('#playlist-select').selectOption('youtube:list-a');
  await requestStarted;
  await page.evaluate(() => { ytPlayer.duration = 90; });
  await page.locator('#playlist-list button').first().click();
  await page.evaluate(() => playerOptions.events.onStateChange({ data: YT.PlayerState.PLAYING }));
  await page.waitForFunction(() => playingTrack?.duration === '01:30');
  release();
  await page.waitForFunction(() => document.querySelectorAll('#playlist-list .playlist-metric')[1]?.textContent === '02:00');
  const durations = page.locator('#playlist-list .playlist-metric');
  assert.equal(await durations.first().textContent(), '01:30');
  assert.equal(await durations.nth(2).textContent(), '05:00');
});

test('changing the API key restarts an in-flight duration lookup', async (t) => {
  const { page } = await setup(t);
  let release;
  let requested;
  let calls = 0;
  const gate = new Promise((resolve) => { release = resolve; });
  const requestStarted = new Promise((resolve) => { requested = resolve; });
  t.after(() => release());
  await page.route('**/youtube/v3/videos?*', async (route) => {
    if (new URL(route.request().url()).searchParams.get('part') !== 'contentDetails') return route.fallback();
    const call = ++calls;
    if (call === 1) {
      requested();
      await gate;
    }
    return route.fulfill({ json: { items: [
      { id: 'aaaaaaaaaaa', contentDetails: { duration: call === 1 ? 'PT9M' : 'PT5M' } },
    ] } });
  });
  await signIn(page);
  await page.getByRole('button', { name: 'YT', exact: true }).click();
  await page.locator('#playlist-select').selectOption('youtube:list-a');
  await requestStarted;
  await page.locator('#youtube-settings').click();
  await page.locator('#api-key-input').fill('new-api-key');
  await page.locator('#credentials-form button[type="submit"]').click();
  await page.waitForFunction(() => document.querySelector('#playlist-list .playlist-metric')?.textContent === '05:00');
  release();
  await page.waitForTimeout(100);
  assert.equal(calls, 2);
  assert.equal(await page.locator('#playlist-list .playlist-metric').first().textContent(), '05:00');
});

for (const change of ['playlist', 'sign-out', 'credentials']) {
  test(`late playlist durations are ignored after ${change}`, { timeout: 20000 }, async (t) => {
    const { page } = await setup(t, null, { unifiedSignIn: true });
    let release;
    let requested;
    const gate = new Promise((resolve) => { release = resolve; });
    const requestStarted = new Promise((resolve) => { requested = resolve; });
    t.after(() => release());
    await page.route('**/youtube/v3/videos?*', async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get('part') !== 'contentDetails'
        || !url.searchParams.get('id').includes('aaaaaaaaaaa')) return route.fallback();
      requested();
      await gate;
      return route.fulfill({ json: { items: [{ id: 'aaaaaaaaaaa', contentDetails: { duration: 'PT5M' } }] } });
    });
    await page.locator('#account-google-button button').click();
    await page.waitForFunction(() => historySync?.token && !historySyncBusy);
    await page.locator('#youtube-login').click();
    await page.waitForFunction(() => document.querySelectorAll('#playlist-select option').length === 6);
    await page.getByRole('button', { name: 'YT', exact: true }).click();
    await page.locator('#playlist-select').selectOption('youtube:list-a');
    await requestStarted;
    await page.evaluate(() => { window.pendingPlaylist = currentList(); });
    if (change === 'playlist') {
      await page.locator('#playlist-select').selectOption('youtube:list-b');
      await page.waitForFunction(() => document.querySelector('#playlist-info').textContent.includes('PLAYLIST B'));
    } else if (change === 'sign-out') {
      await page.locator('#account-sign-out:enabled').click();
    } else {
      await page.locator('#youtube-settings').click();
      await page.locator('#client-id-input').fill('other.apps.googleusercontent.com');
      await page.locator('#credentials-form button[type="submit"]').click();
    }
    release();
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => window.pendingPlaylist.tracks[0].duration), '--:--');
    assert.equal(await page.locator('#playlist-select').inputValue(), change === 'playlist' ? 'youtube:list-b' : 'favorites');
    assert.doesNotMatch(await page.locator('#playlist-status').textContent(), /Could not load all video durations/);
  });
}

test('playlist filter matches as typed without changing the selected list or playback', { timeout: 20000 }, async (t) => {
  const { page, requests, releaseSlow } = await setup(t);
  await page.getByRole('button', { name: 'YT', exact: true }).click();
  await signIn(page);
  const select = page.locator('#playlist-select');
  const filter = page.getByRole('searchbox', { name: 'FIND' });
  const visibleOptions = () => select.locator('option:not([hidden])').allTextContents();
  assert.deepEqual(await visibleOptions(),
    ['Local Videos', 'Empty playlist', 'Playlist A', 'Playlist B', 'Slow playlist', 'Unavailable']);

  await select.selectOption('youtube:list-a');
  await page.waitForFunction(() => document.querySelector('#playlist-info').textContent.includes('PLAYLIST A'));
  await page.locator('#playlist-list button').first().click();
  const eventsBefore = await page.evaluate(() => window.playerEvents.length);
  const requestsBefore = requests.length;
  await filter.fill('pLaYlIsT');
  assert.deepEqual(await visibleOptions(), ['Empty playlist', 'Playlist A', 'Playlist B', 'Slow playlist']);
  await filter.fill('playlist b');
  assert.deepEqual(await visibleOptions(), ['Playlist B']);
  assert.equal(await select.inputValue(), 'youtube:list-a');
  assert.equal(await page.locator('#playlist-list button').count(), 3);
  assert.equal(await page.evaluate(() => window.playerEvents.length), eventsBefore);
  assert.equal(requests.length, requestsBefore);
  await select.selectOption('youtube:list-b');
  await page.waitForFunction(() => document.querySelector('#playlist-info').textContent.includes('PLAYLIST B'));
  await filter.fill('no match');
  assert.deepEqual(await visibleOptions(), []);
  assert.match(await page.locator('#playlist-filter-status').textContent(), /No matching playlists/);
  assert.equal(await select.inputValue(), 'youtube:list-b');
  await filter.fill('local');
  assert.deepEqual(await visibleOptions(), ['Local Videos']);
  await select.selectOption('favorites');
  assert.equal(await select.inputValue(), 'favorites');

  await filter.fill('');
  await select.selectOption('youtube:slow');
  while (!requests.some((request) => request.params.playlistId === 'slow')) await page.waitForTimeout(20);
  await filter.fill('empty');
  releaseSlow();
  await page.waitForFunction(() => document.querySelector('#playlist-info').textContent.includes('SLOW PLAYLIST'));
  assert.equal(await select.inputValue(), 'youtube:slow');
  assert.deepEqual(await visibleOptions(), ['Empty playlist']);
  await filter.fill('');
  assert.deepEqual(await visibleOptions(),
    ['Local Videos', 'Empty playlist', 'Playlist A', 'Playlist B', 'Slow playlist', 'Unavailable']);
  await filter.fill('unavailable');
  await select.selectOption('youtube:fail');
  await page.waitForFunction(() => document.querySelector('#playlist-status').textContent.includes('Could not load playlist'));
  assert.equal(await select.inputValue(), 'youtube:slow');
  assert.deepEqual(await visibleOptions(), ['Unavailable']);
  await page.evaluate(() => resetAccountSession());
  assert.equal(await filter.inputValue(), '');
  assert.deepEqual(await visibleOptions(), ['Local Videos']);
});

test('playlist duration column sorts without changing playback order', { timeout: 20000 }, async (t) => {
  const { page, requests } = await setup(t);
  let release;
  let requested;
  const gate = new Promise((resolve) => { release = resolve; });
  const started = new Promise((resolve) => { requested = resolve; });
  t.after(() => release());
  await page.route('**/youtube/v3/playlistItems?*', (route) => {
    if (new URL(route.request().url()).searchParams.get('playlistId') !== 'list-a') return route.fallback();
    return route.fulfill({ json: { items: [
      item('one', 'aaaaaaaaaaa', 'Long'),
      item('two', 'bbbbbbbbbbb', 'Short'),
      item('three', 'ccccccccccc', 'Unknown'),
      item('four', 'ddddddddddd', 'Also short'),
    ] } });
  });
  await page.route('**/youtube/v3/videos?*', async (route) => {
    if (new URL(route.request().url()).searchParams.get('part') !== 'contentDetails') return route.fallback();
    requested();
    await gate;
    return route.fulfill({ json: { items: [
      { id: 'aaaaaaaaaaa', contentDetails: { duration: 'PT1H40M' } },
      { id: 'bbbbbbbbbbb', contentDetails: { duration: 'PT2M' } },
      { id: 'ddddddddddd', contentDetails: { duration: 'PT2M' } },
    ] } });
  });
  await page.getByRole('button', { name: 'YT', exact: true }).click();
  assert.equal(await page.locator('#playlist-columns').isHidden(), true);
  await signIn(page);
  await page.locator('#playlist-select').selectOption('youtube:list-a');
  await started;
  const items = page.locator('#playlist-list button');
  const ids = () => items.evaluateAll((buttons) => buttons.map((button) => button.dataset.track));
  const time = page.locator('[data-playlist-sort="time"]');
  assert.deepEqual(await page.locator('#playlist-columns button').allTextContents(), ['VIDEO', 'TIME']);
  assert.deepEqual(await items.locator('.playlist-metric').allTextContents(), ['--:--', '--:--', '--:--', '--:--']);
  await time.click();
  assert.deepEqual(await ids(), ['1', '2', '3', '4']);
  release();
  await page.waitForFunction(() => document.querySelector('#playlist-list .playlist-metric')?.textContent === '100:00');
  assert.deepEqual(await ids(), ['1', '2', '4', '3']);
  assert.equal(await items.last().locator('.playlist-metric').getAttribute('aria-label'), 'Video duration: unavailable');
  await time.focus();
  await page.keyboard.press('Enter');
  assert.deepEqual(await ids(), ['2', '4', '1', '3']);
  assert.match(await time.getAttribute('aria-label'), /ascending/);
  await items.first().click();
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.getByRole('button', { name: 'Next track' }).click();
  assert.equal(await page.evaluate(() => playingTrack.playlistItemId), 'three');
  await page.locator('[data-playlist-sort="original"]').click();
  assert.deepEqual(await ids(), ['1', '2', '3', '4']);
  assert.equal(requests.some((request) => request.params.part === 'statistics'), false);
  await page.locator('#playlist-select').selectOption('favorites');
  assert.equal(await page.locator('#playlist-columns').isHidden(), true);
});

test('playlist duration columns align on a narrow screen', { timeout: 20000 }, async (t) => {
  const { page } = await setup(t);
  await signIn(page);
  await page.getByRole('button', { name: 'YT', exact: true }).click();
  await page.locator('#playlist-select').selectOption('youtube:list-a');
  await page.waitForFunction(() => document.querySelectorAll('#playlist-list button').length === 3);
  await page.setViewportSize({ width: 360, height: 720 });
  const layout = await page.evaluate(() => {
    const headers = [...document.querySelectorAll('#playlist-columns button')];
    const cells = [...document.querySelector('#playlist-list button').children];
    return {
      pageFits: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      offsets: headers.map((header, index) => Math.abs(header.getBoundingClientRect().left - cells[index].getBoundingClientRect().left)),
    };
  });
  assert.equal(layout.pageFits, true);
  assert.ok(layout.offsets.every((offset) => offset <= 3), `Columns should align: ${layout.offsets}`);
});

test('playlist errors and late responses leave the selected local or newer view intact', { timeout: 20000 }, async (t) => {
  const { page, requests, releaseSlow } = await setup(t);
  await page.getByRole('button', { name: 'YT', exact: true }).click();
  await openVideo(page, 'lllllllllll');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('eraudio:added-tracks') || '[]')[0]?.title === 'Local video');
  const saved = await page.evaluate(() => localStorage.getItem('eraudio:added-tracks'));
  await signIn(page);
  const select = page.locator('#playlist-select');
  await select.selectOption('youtube:fail');
  await page.waitForFunction(() => document.querySelector('#playlist-status').textContent.includes('Could not load playlist'));
  assert.equal(await select.inputValue(), 'favorites');
  assert.equal(await page.locator('#playlist-list button').first().getAttribute('data-video-id'), 'lllllllllll');
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:added-tracks')), saved);

  await select.selectOption('youtube:slow');
  while (!requests.some((request) => request.params.playlistId === 'slow')) {
    await page.waitForTimeout(20);
  }
  await select.selectOption('youtube:list-b');
  await page.waitForFunction(() => document.querySelector('#playlist-info').textContent.includes('PLAYLIST B'));
  releaseSlow();
  await page.waitForTimeout(150);
  assert.equal(await select.inputValue(), 'youtube:list-b');
  assert.equal(await page.locator('#playlist-list button').first().getAttribute('data-video-id'), 'ccccccccccc');
  await page.evaluate(() => playHistoryEntry({ videoId: 'ccccccccccc', start: 0, title: 'First B' }));
  assert.equal(await page.evaluate(() => playingList), null);
  await select.selectOption('youtube:empty');
  await page.waitForFunction(() => document.querySelector('#playlist-status').textContent.includes('has no videos'));
  assert.equal(await page.locator('#playlist-list button').count(), 0);
  await select.selectOption('favorites');
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:added-tracks')), saved);
});

test('resetting YouTube settings cancels an in-flight playlist without changing local videos', { timeout: 20000 }, async (t) => {
  const { page, requests, releaseSlow } = await setup(t);
  await page.getByRole('button', { name: 'YT', exact: true }).click();
  await openVideo(page, 'lllllllllll');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('eraudio:added-tracks') || '[]')[0]?.title === 'Local video');
  const saved = await page.evaluate(() => localStorage.getItem('eraudio:added-tracks'));
  await signIn(page);
  const select = page.locator('#playlist-select');
  await select.selectOption('youtube:slow');
  while (!requests.some((request) => request.params.playlistId === 'slow')) {
    await page.waitForTimeout(20);
  }
  await page.evaluate(() => resetAccountSession());
  releaseSlow();
  await page.waitForTimeout(150);
  assert.deepEqual(await select.locator('option').allTextContents(), ['Local Videos']);
  assert.equal(await select.inputValue(), 'favorites');
  assert.equal(await page.locator('#playlist-list button').first().getAttribute('data-video-id'), 'lllllllllll');
  assert.equal(await page.evaluate(() => localStorage.getItem('eraudio:added-tracks')), saved);
  assert.equal(requests.some((request) => request.params.pageToken === 'slow-next'), false);
});

async function checkPlaylistHistory(t, endFirst) {
  const { page } = await setup(t);
  await page.getByRole('button', { name: 'YT', exact: true }).click();
  await openVideo(page, 'aaaaaaaaaaa');
  await page.evaluate(async (endFirst) => {
    await localHistoryReady;
    window.testNow = new Date(2026, 2, 9, 12).getTime();
    Date.now = () => window.testNow;
    ytPlayer.duration = 60;
    ytPlayer.position = 0;
    recordListening(YT.PlayerState.PLAYING);
    window.testNow += 7000;
    ytPlayer.position = 7;
    recordListening(YT.PlayerState.PLAYING);
    if (endFirst) {
      ytPlayer.state = YT.PlayerState.ENDED;
      onPlayerStateChange({ data: YT.PlayerState.ENDED });
    }
    await listeningHistory.queue;
  }, endFirst);
  await signIn(page);
  await page.locator('#playlist-select').selectOption('youtube:list-a');
  await page.waitForFunction(() => document.querySelector('#playlist-info').textContent.includes('PLAYLIST A'));
  await page.locator('#playlist-list button').first().click();
  if (endFirst) await page.getByRole('button', { name: 'Play', exact: true }).click();
  const history = await page.evaluate(async () => {
    window.testNow += 1000;
    ytPlayer.position = 0;
    recordListening(YT.PlayerState.PLAYING);
    window.testNow += 7000;
    ytPlayer.position = 7;
    recordListening(YT.PlayerState.PLAYING);
    ytPlayer.state = YT.PlayerState.ENDED;
    onPlayerStateChange({ data: YT.PlayerState.ENDED });
    await listeningHistory.queue;
    return listeningHistory.getAll();
  });
  assert.equal(history.videos.length, 1);
  assert.equal(history.videos[0].videoId, 'aaaaaaaaaaa');
  assert.equal(history.videos[0].plays, 2);
  assert.notEqual(history.spans[0].sessionId, history.spans[1].sessionId);
  assert.ok(history.spans.every((span) => span.playedUntil > span.playedAt && span.sessionStartedAt <= span.playedAt));
  assert.deepEqual(history.spans.map(({ videoId, start, end }) => ({ videoId, start, end })), [
    { videoId: 'aaaaaaaaaaa', start: 0, end: 7 },
    { videoId: 'aaaaaaaaaaa', start: 0, end: 7 },
  ]);
  const today = await page.evaluate((data) => ErAudioHistory.filterPeriod(data, 'today'), history);
  assert.equal(today.videos[0].plays, 2);
  await page.getByRole('button', { name: 'TOP', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#history-list .history-count')?.textContent === '2'
    && document.querySelector('#history-list .history-time')?.textContent === '00:14'
    && document.querySelector('[data-history-sort="listens"]').textContent.startsWith('LISTENS'));
  await page.getByRole('radio', { name: 'VIDEOS', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#history-list .history-count')?.textContent === '2'
    && document.querySelector('#history-list .history-time')?.textContent === '00:14'
    && document.querySelector('[data-history-sort="listens"]').textContent.startsWith('PLAYS'));
  await page.reload();
  await page.waitForFunction(() => ytReady);
  await page.getByRole('button', { name: 'TOP', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#history-list .history-count')?.textContent === '2'
    && document.querySelector('#history-list .history-time')?.textContent === '00:14'
    && document.querySelector('[data-history-sort="listens"]').textContent.startsWith('LISTENS'));
}

test('TOP combines the same video across playlists after finishing', { timeout: 20000 }, (t) => checkPlaylistHistory(t, true));
test('TOP combines the same video across playlists when restarted while playing', { timeout: 20000 }, (t) => checkPlaylistHistory(t, false));

test('pausing and resuming still counts as one play', { timeout: 20000 }, async (t) => {
  const { page } = await setup(t);
  await page.getByRole('button', { name: 'YT', exact: true }).click();
  await openVideo(page, 'aaaaaaaaaaa');
  const history = await page.evaluate(async () => {
    await localHistoryReady;
    window.testNow = Date.now();
    Date.now = () => window.testNow;
    ytPlayer.duration = 60;
    ytPlayer.position = 0;
    recordListening(YT.PlayerState.PLAYING);
    window.testNow += 7000;
    ytPlayer.position = 7;
    recordListening(YT.PlayerState.PLAYING);
    ytPlayer.state = YT.PlayerState.PAUSED;
    onPlayerStateChange({ data: YT.PlayerState.PAUSED });
    window.testNow += 1000;
    ytPlayer.state = YT.PlayerState.PLAYING;
    onPlayerStateChange({ data: YT.PlayerState.PLAYING });
    window.testNow += 7000;
    ytPlayer.position = 14;
    recordListening(YT.PlayerState.PLAYING);
    ytPlayer.state = YT.PlayerState.ENDED;
    onPlayerStateChange({ data: YT.PlayerState.ENDED });
    await listeningHistory.queue;
    return listeningHistory.getAll();
  });
  assert.equal(history.videos[0].plays, 1);
  assert.deepEqual(history.spans.map(({ start, end }) => ({ start, end })), [{ start: 0, end: 14 }]);
});
