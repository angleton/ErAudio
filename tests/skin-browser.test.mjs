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
  'PLEDIT.TXT': strToU8('[Text]\nNormal=#ffffff\nCurrent=#bbd2ff\nNormalBG=#1c3d7d\nSelectedBG=#6788c9\n'),
});

for (const [name, engine] of [['chromium', chromium], ['firefox', firefox]]) {
  test(`classic skins lock native size and restore the resizable player (${name})`, async (t) => {
    const root = new URL('../', import.meta.url);
    const allowed = new Set(['index.html', 'styles.css', 'app.js', 'history.js', 'history-sync.js',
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
    await page.locator('#skin-choose').waitFor({ state: 'visible' });
    await page.locator('#player-resize').focus();
    await page.keyboard.press('ArrowUp');
    const defaultHeight = await page.locator('.main-window').evaluate((el) => el.getBoundingClientRect().height);
    await page.locator('#skin-file').setInputFiles({ name: 'test.wsz', mimeType: 'application/zip', buffer: Buffer.from(fixture) });
    await page.waitForFunction(() => document.querySelector('#skin-status').textContent.includes('Skin applied:'));
    assert.deepEqual(await page.locator('.main-window').evaluate((el) => {
      const { width, height } = el.getBoundingClientRect();
      return { width, height };
    }), { width: 275, height: 116 });
    assert.equal(await page.locator('#player-resize').isVisible(), false);
    await page.locator('#skin-menu-toggle').click();
    assert.equal(await page.locator('#skin-reset').isVisible(), true);
    assert.equal(await page.locator('#btn-video').isVisible(), true);
    assert.equal(await page.locator('#skin-menu-toggle').getAttribute('aria-expanded'), 'true');
    await page.setViewportSize({ width: 800, height: 800 });
    assert.equal(await page.locator('.main-window').evaluate((el) => el.getBoundingClientRect().height), 116);
    await page.locator('#skin-menu').waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 1000, height: 900 });
    await page.locator('#skin-menu-toggle').click();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#skin-menu').isVisible(), false);
    assert.equal(await page.locator('.transport-btn.play').evaluate((el) => getComputedStyle(el).backgroundImage.startsWith('url("data:image/png')), true);
    assert.equal(await page.locator('.playlist-list').first().evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(28, 61, 125)');
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#skin-status').textContent.includes('Skin restored:'));

    await page.locator('#skin-file').setInputFiles({ name: 'invalid.wsz', mimeType: 'application/zip', buffer: Buffer.from('not an archive') });
    await page.waitForFunction(() => document.querySelector('#skin-status').textContent.includes('Could not apply skin:'));
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('skin-active')), true);
    const duplicate = zipSync({ 'main.bmp': bitmap(275, 116), 'nested/MAIN.BMP': bitmap(275, 116) });
    await page.locator('#skin-file').setInputFiles({ name: 'duplicate.wsz', mimeType: 'application/zip', buffer: Buffer.from(duplicate) });
    await page.waitForFunction(() => document.querySelector('#skin-status').textContent.includes('duplicate main.bmp'));
    const expanded = zipSync({ 'pledit.txt': new Uint8Array(8 * 1024 * 1024 + 1) });
    await page.locator('#skin-file').setInputFiles({ name: 'oversized.wsz', mimeType: 'application/zip', buffer: Buffer.from(expanded) });
    await page.waitForFunction(() => document.querySelector('#skin-status').textContent.includes('too large'));
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#skin-status').textContent.includes('Skin restored: test.wsz'));

    const paletteOnly = zipSync({ 'pledit.txt': strToU8('[Text]\nNormalBG=#123456\n') });
    await page.locator('#skin-file').setInputFiles({ name: 'palette.zip', mimeType: 'application/zip', buffer: Buffer.from(paletteOnly) });
    await page.waitForFunction(() => document.querySelector('#skin-status').textContent.includes('Skin applied: palette.zip'));
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('skin-has-buttons')), false);
    assert.equal(await page.locator('.playlist-list').first().evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(18, 52, 86)');

    assert.equal(await page.locator('.main-window').evaluate((el) => el.getBoundingClientRect().height), 116);
    await page.locator('#skin-menu-toggle').click();
    await page.locator('#visualizer-minimize').click();
    assert.equal(await page.locator('.main-window').evaluate((el) => el.getBoundingClientRect().height), 116);
    await page.locator('#visualizer-minimize').click();
    await page.locator('#skin-reset').click();
    await page.waitForFunction(() => document.querySelector('#skin-status').textContent.startsWith('Skin removed.'));
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('skin-active')), false);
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
