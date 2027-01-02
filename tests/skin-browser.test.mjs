import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import test from 'node:test';
import { zipSync, strToU8 } from 'fflate';
import { chromium, firefox } from 'playwright';

function bitmap(width, height) {
  const stride = Math.ceil(width * 3 / 4) * 4;
  const bytes = Buffer.alloc(54 + stride * height, 0x40);
  bytes.write('BM');
  bytes.writeUInt32LE(bytes.length, 2);
  bytes.writeUInt32LE(54, 10);
  bytes.writeUInt32LE(40, 14);
  bytes.writeInt32LE(width, 18);
  bytes.writeInt32LE(height, 22);
  bytes.writeUInt16LE(1, 26);
  bytes.writeUInt16LE(24, 28);
  bytes.writeUInt32LE(0, 30);
  bytes.writeUInt32LE(stride * height, 34);
  return bytes;
}

const fixture = zipSync({
  'MAIN.BMP': bitmap(275, 116),
  'CBUTTONS.BMP': bitmap(136, 36),
  'TITLEBAR.BMP': bitmap(344, 87),
  'PLEDIT.BMP': bitmap(280, 186),
  'PLEDIT.TXT': strToU8('[Text]\nNormal=#ffffff\nCurrent=#bbd2ff\nNormalBG=#1c3d7d\nSelectedBG=#6788c9\nmbBG=#c5c9d4\nmbFG=#000000\nFont=Arial\n'),
});

for (const [name, engine] of [['chromium', chromium], ['firefox', firefox]]) {
  test(`classic skins lock native size and restore the resizable player (${name})`, async (t) => {
    const root = new URL('../', import.meta.url);
    const allowed = new Set(['index.html', 'styles.css', 'app.js', 'history.js', 'history-sync.js', 'local-audio.js',
      'updates/web.js', 'updates/playback.js', 'updates/updates.css',
      'bpm/tempo.js', 'visualizer/spectrum.js', 'visualizer/drawn-spectrum.js',
      'skin/skin.js', 'skin/vendor/fflate.js']);
    const server = createServer(async (req, res) => {
      const path = req.url === '/' ? 'index.html' : req.url.slice(1).split('?')[0];
      if (!allowed.has(path)) return res.writeHead(404).end();
      try {
        const content = await readFile(new URL(path, root));
        const type = path.endsWith('.html') ? 'text/html' : path.endsWith('.css') ? 'text/css' : 'text/javascript';
        res.writeHead(200, { 'Content-Type': type }).end(content);
      } catch (error) {
        res.writeHead(500).end(String(error));
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
    await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(origin);
    const loadSkin = page.locator('#skin-choose');
    await loadSkin.waitFor({ state: 'visible' });
    await loadSkin.hover();
    assert.equal(await loadSkin.getAttribute('title'), 'Load a classic Winamp skin (.wsz or .zip)');
    assert.equal(await page.locator('#event-notice').isVisible(), false);
    await page.getByRole('button', { name: 'Next track' }).click({ button: 'right' });
    await page.getByRole('menuitemradio', { name: 'CURRENT PL' }).click();
    await page.getByRole('button', { name: 'Next PL item' }).click();
    await page.getByRole('button', { name: 'Previous PL item' }).click();
    assert.match(await page.locator('#event-status').textContent(), /Open a video before navigating PL/);
    assert.equal(await page.locator('#event-status p').count(), 1);
    await page.locator('#volume').fill('50');
    assert.match(await page.locator('#event-status').textContent(), /Open a video before navigating PL/);
    assert.equal(await page.locator('#event-notice').isVisible(), true);
    await page.locator('#event-dismiss').click();
    assert.equal(await page.locator('#event-notice').isVisible(), false);
    await page.locator('#player-resize').focus();
    await page.keyboard.press('ArrowUp');
    const defaultHeight = await page.locator('.main-window').evaluate((el) => el.getBoundingClientRect().height);
    assert.equal(await page.locator('#skin-pl').isVisible(), false);
    await page.locator('#btn-pl').click();
    await page.locator('#skin-file').setInputFiles({ name: 'test.wsz', mimeType: 'application/zip', buffer: Buffer.from(fixture) });
    await page.waitForFunction(() => document.querySelector('#skin-status').textContent.includes('Skin applied:'));
    assert.deepEqual(await page.locator('.main-window').evaluate((el) => {
      const { width, height } = el.getBoundingClientRect();
      return { width, height };
    }), { width: 275, height: 116 });
    assert.equal(await page.locator('#player-resize').isVisible(), false);
    assert.equal(await page.locator('#skin-pl').getAttribute('aria-pressed'), 'true');
    await page.locator('#skin-pl').click();
    assert.equal(await page.locator('#playlist-window').isVisible(), false);
    assert.equal(await page.locator('#btn-pl').getAttribute('aria-pressed'), 'false');
    await page.locator('#skin-menu-toggle').click();
    assert.equal(await page.locator('#skin-reset').isVisible(), true);
    await page.locator('#about-open').click();
    assert.match(await page.locator('#about-dialog').textContent(), /audio-first YouTube player/);
    assert.equal(await page.getByRole('link', { name: 'Eric Angleton' }).getAttribute('href'), 'https://ericangleton.com/about/');
    assert.equal(await page.getByRole('link', { name: 'Privacy Policy' }).getAttribute('href'), 'privacy.html');
    await page.locator('#about-close').click();
    await page.locator('#skin-menu-toggle').click();
    assert.equal(await page.locator('#btn-video').isVisible(), true);
    assert.equal(await page.locator('#skin-menu-toggle').getAttribute('aria-expanded'), 'true');
    await loadSkin.hover();
    assert.equal(await loadSkin.getAttribute('title'), 'Load a classic Winamp skin (.wsz or .zip)');
    await page.setViewportSize({ width: 800, height: 800 });
    assert.equal(await page.locator('.main-window').evaluate((el) => el.getBoundingClientRect().height), 116);
    await page.locator('#skin-menu').waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 1000, height: 900 });
    await page.locator('#skin-menu-toggle').click();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#skin-menu').isVisible(), false);
    assert.equal(await page.locator('.transport-btn.play').evaluate((el) => getComputedStyle(el).backgroundImage.startsWith('url("data:image/png')), true);
    const skinnedPlay = page.locator('.transport-btn.play');
    assert.equal(await skinnedPlay.evaluate((el) => el.classList.contains('autoplay-enabled')), true);
    assert.equal(await skinnedPlay.locator('.transport-icon-fill').first().evaluate((el) => getComputedStyle(el).fill),
      await skinnedPlay.evaluate((el) => getComputedStyle(el).color));
    await skinnedPlay.click({ button: 'right' });
    assert.equal(await skinnedPlay.evaluate((el) => el.classList.contains('autoplay-enabled')), false);
    assert.match(await skinnedPlay.evaluate((el) => getComputedStyle(el).backgroundImage), /data:image\/png/);
    await skinnedPlay.click({ button: 'right' });
    assert.equal(await skinnedPlay.evaluate((el) => el.classList.contains('autoplay-enabled')), true);
    assert.equal(await page.locator('.playlist-list').first().evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(28, 61, 125)');
    await page.locator('#skin-ml').focus();
    await page.keyboard.press('Space');
    await page.locator('#skin-pl').click();
    assert.equal(await page.locator('#skin-ml').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#skin-pl').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#btn-vid').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#btn-pl').getAttribute('aria-pressed'), 'true');
    for (const selector of ['#videos-window', '#playlist-window']) {
      const pane = page.locator(selector);
      assert.equal(await pane.isVisible(), true);
      assert.match(await pane.locator('.title-bar').evaluate((el) => getComputedStyle(el).backgroundImage), /data:image\/png/);
      assert.match(await pane.evaluate((el) => getComputedStyle(el).backgroundImage), /data:image\/png/);
      assert.match(await pane.locator('.playlist-footer').evaluate((el) => getComputedStyle(el).backgroundImage), /data:image\/png/);
      assert.match(await pane.locator('.playlist-list:visible').evaluate((el) => getComputedStyle(el).fontFamily), /Arial/i);
    }
    const playlistHeight = (await page.locator('#playlist-window').boundingBox()).height;
    await page.locator('#playlist-resize').press('ArrowDown');
    assert.ok((await page.locator('#playlist-window').boundingBox()).height > playlistHeight);
    assert.equal(await page.locator('.main-window').evaluate((el) => el.getBoundingClientRect().height), 116);
    for (const action of ['add-url', 'remove-track', 'select-all']) {
      const button = page.locator(`#videos-window [data-action="${action}"]`);
      assert.match(await button.evaluate((el) => getComputedStyle(el).backgroundImage), /data:image\/png/);
      assert.equal(await button.evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(197, 201, 212)');
    }
    await page.locator('#videos-window [data-action="add-url"]').click();
    assert.equal(await page.locator('#open-dialog').evaluate((el) => el.open), true);
    await page.locator('#youtube-input').fill('aaaaaaaaaaa');
    await page.locator('#open-form [type="submit"]').click();
    assert.equal(await page.locator('#playlist-list [data-track]').count(), 1);
    await page.locator('#videos-window [data-action="select-all"]').click();
    assert.equal(await page.locator('#playlist-list [data-track]').getAttribute('aria-pressed'), 'true');
    await page.locator('#videos-window [data-action="remove-track"]').click();
    assert.equal(await page.locator('#playlist-list [data-track]').count(), 0);
    await page.setViewportSize({ width: 360, height: 900 });
    for (const selector of ['#videos-window [data-action="add-url"]', '#videos-window [data-action="remove-track"]',
      '#videos-window [data-action="select-all"]', '#playlist-window #marker-source-toggle']) {
      const { x, width } = await page.locator(selector).boundingBox();
      assert.ok(x >= 0 && x + width <= 360, `${selector} should fit in the viewport`);
    }
    await page.setViewportSize({ width: 1000, height: 900 });
    await page.locator('#skin-menu-toggle').scrollIntoViewIfNeeded();
    await page.locator('#skin-menu-toggle').click();
    await page.locator('#btn-vid').click();
    assert.equal(await page.locator('#skin-ml').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('#videos-window').isVisible(), false);
    await page.locator('#skin-ml').click();
    assert.equal(await page.locator('#btn-vid').getAttribute('aria-pressed'), 'true');
    await page.locator('#videos-window .pane-minimize').click();
    assert.equal(await page.locator('#videos-window').isVisible(), false);
    assert.equal(await page.locator('#skin-ml').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'skin-ml');
    await page.locator('#playlist-window .pane-minimize').click();
    assert.equal(await page.locator('#playlist-window').isVisible(), false);
    assert.equal(await page.locator('#skin-pl').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'skin-pl');
    await page.locator('#skin-menu-toggle').click();
    assert.equal(await page.locator('#skin-menu').evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(28, 61, 125)');
    assert.equal(await page.locator('#live-bpm').evaluate((el) => getComputedStyle(el).color), 'rgb(255, 255, 255)');
    for (const selector of ['#skin-menu .title-bar', '#skin-menu .toggle-buttons']) {
      assert.equal(await page.locator(selector).evaluate((el) => {
        const bounds = el.getBoundingClientRect();
        return [...el.children].every((child) => {
          const rect = child.getBoundingClientRect();
          return !rect.height || getComputedStyle(child).position === 'absolute'
            || (rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1);
        });
      }), true);
    }
    const beatBefore = await page.locator('#beat-light').getAttribute('aria-pressed');
    await page.locator('#beat-light').click();
    assert.notEqual(await page.locator('#beat-light').getAttribute('aria-pressed'), beatBefore);
    await page.locator('#btn-pf').click();
    assert.equal(await page.locator('#pitchfork-window').isVisible(), true);
    assert.equal(await page.locator('#pitchfork-window .plugin-body').evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(28, 61, 125)');
    assert.equal(await page.locator('#pitchfork-window .pf-btn').first().evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(197, 201, 212)');
    await page.locator('#pitchfork-window .pf-left [data-step-size="small"][data-step-dir="up"]').click();
    assert.notEqual(await page.locator('#val-speed').textContent(), '0.00%');
    await page.locator('#skin-menu-toggle').click();
    await page.locator('#btn-hist').click();
    assert.equal(await page.locator('#history-list').evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(28, 61, 125)');
    await page.locator('#history-list .playlist-empty').waitFor();
    assert.equal(await page.locator('#history-list .playlist-empty').evaluate((el) => getComputedStyle(el).color), 'rgb(255, 255, 255)');
    const historyHeight = (await page.locator('#history-window').boundingBox()).height;
    await page.locator('#history-resize').press('ArrowDown');
    assert.ok((await page.locator('#history-window').boundingBox()).height > historyHeight);
    await page.locator('#skin-menu-toggle').click();
    await page.locator('#btn-recent').click();
    assert.equal(await page.locator('#recent-window').evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(28, 61, 125)');
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#skin-status').textContent.includes('Skin restored:'));
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('skin-has-playlist')), true);

    await page.locator('#skin-file').setInputFiles({ name: 'invalid.wsz', mimeType: 'application/zip', buffer: Buffer.from('not an archive') });
    await page.waitForFunction(() => document.querySelector('#skin-status').textContent.includes('Could not apply skin:'));
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('skin-active')), true);
    const duplicate = zipSync({ 'main.bmp': bitmap(275, 116), 'nested/MAIN.BMP': bitmap(275, 116) });
    await page.locator('#skin-file').setInputFiles({ name: 'duplicate.wsz', mimeType: 'application/zip', buffer: Buffer.from(duplicate) });
    await page.waitForFunction(() => document.querySelector('#skin-status').textContent.includes('duplicate main.bmp'));
    const expanded = zipSync({ 'pledit.txt': new Uint8Array(8 * 1024 * 1024 + 1) });
    await page.locator('#skin-file').setInputFiles({ name: 'oversized.wsz', mimeType: 'application/zip', buffer: Buffer.from(expanded) });
    await page.waitForFunction(() => document.querySelector('#skin-status').textContent.includes('too large'));
    const brokenPlaylist = zipSync({ 'main.bmp': bitmap(275, 116), 'pledit.bmp': bitmap(100, 100) });
    await page.locator('#skin-file').setInputFiles({ name: 'broken-playlist.wsz', mimeType: 'application/zip', buffer: Buffer.from(brokenPlaylist) });
    await page.waitForFunction(() => document.querySelector('#skin-status').textContent.includes('invalid dimensions'));
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#skin-status').textContent.includes('Skin restored: test.wsz'));

    const shortPlaylist = zipSync({ 'pledit.bmp': bitmap(204, 110),
      'pledit.txt': strToU8('[Text]\nFont=Arial";color:red;/*\n') });
    await page.locator('#skin-file').setInputFiles({ name: 'short.wsz', mimeType: 'application/zip', buffer: Buffer.from(shortPlaylist) });
    await page.waitForFunction(() => document.querySelector('#skin-status').textContent.includes('Skin applied: short.wsz'));
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('skin-has-playlist')), true);
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('skin-has-playlist-font')), false);
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('skin-has-palette')), false);
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('skin-has-menu-palette')), false);
    assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue('--skin-playlist-add')), '');

    const textPalette = zipSync({ 'pledit.txt': strToU8('[Text]\nNormal=#112233\nNormalBG=#eeeeee\n') });
    await page.locator('#skin-file').setInputFiles({ name: 'text-palette.zip', mimeType: 'application/zip', buffer: Buffer.from(textPalette) });
    await page.waitForFunction(() => document.querySelector('#skin-status').textContent.includes('Skin applied: text-palette.zip'));
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('skin-has-palette')), true);
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('skin-has-menu-palette')), false);
    assert.equal(await page.locator('#pitchfork-window .pf-btn').first().evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(238, 238, 238)');
    assert.equal(await page.locator('#pitchfork-window .pf-btn').first().evaluate((el) => getComputedStyle(el).color), 'rgb(17, 34, 51)');

    const menuPalette = zipSync({ 'pledit.txt': strToU8('[Text]\nmbBG=#ddeeff\nmbFG=#112233\n') });
    await page.locator('#skin-file').setInputFiles({ name: 'menu-palette.zip', mimeType: 'application/zip', buffer: Buffer.from(menuPalette) });
    await page.waitForFunction(() => document.querySelector('#skin-status').textContent.includes('Skin applied: menu-palette.zip'));
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('skin-has-palette')), false);
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('skin-has-menu-palette')), true);
    assert.equal(await page.locator('#pitchfork-window .pf-btn').first().evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(221, 238, 255)');

    const paletteOnly = zipSync({ 'pledit.txt': strToU8('[Text]\nNormalBG=#123456\n') });
    await page.locator('#skin-file').setInputFiles({ name: 'palette.zip', mimeType: 'application/zip', buffer: Buffer.from(paletteOnly) });
    await page.waitForFunction(() => document.querySelector('#skin-status').textContent.includes('Skin applied: palette.zip'));
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('skin-has-buttons')), false);
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('skin-has-playlist')), false);
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('skin-has-palette')), false);
    assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue('--skin-playlist-top-left')), '');
    assert.equal(await page.locator('.playlist-list').first().evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(18, 52, 86)');

    assert.equal(await page.locator('.main-window').evaluate((el) => el.getBoundingClientRect().height), 116);
    await page.locator('#skin-menu-toggle').click();
    await page.locator('#visualizer-minimize').click();
    assert.equal(await page.locator('.main-window').evaluate((el) => el.getBoundingClientRect().height), 116);
    await page.locator('#visualizer-minimize').click();
    await page.locator('#skin-reset').click();
    await page.waitForFunction(() => document.querySelector('#skin-status').textContent.startsWith('Skin removed.'));
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('skin-active')), false);
    assert.equal(await page.locator('#skin-pl').isVisible(), false);
    assert.equal(await page.locator('#skin-ml').isVisible(), false);
    assert.equal(await page.locator('.main-window').evaluate((el) => el.getBoundingClientRect().height), defaultHeight);
    await page.locator('#player-resize').focus();
    await page.keyboard.press('ArrowUp');
    const after = await page.locator('.main-window').evaluate((el) => el.getBoundingClientRect().height);
    assert.ok(after < defaultHeight, `default player should resize: ${defaultHeight} -> ${after}`);
    await page.reload();
    await page.waitForFunction(() => !document.querySelector('#skin-choose').disabled);
    assert.equal(await page.locator('#skin-reset').isVisible(), false);
  });
}
