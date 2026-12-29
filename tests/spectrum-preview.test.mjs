import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';

test('player and preview block injected base URLs and embedded objects', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });

  for (const path of ['../index.html', '../visualizer/preview.html', '../visualizer/carousel-preview.html']) {
    await page.goto(new URL(path, import.meta.url).href);
    const result = await page.evaluate(async () => {
      const violations = [];
      document.addEventListener('securitypolicyviolation', (event) => violations.push(event.violatedDirective));
      const originalBase = document.baseURI;
      const base = document.createElement('base');
      base.href = 'https://example.invalid/';
      document.head.append(base);
      const object = document.createElement('object');
      object.data = 'https://example.invalid/plugin';
      document.body.append(object);
      await new Promise((resolve) => setTimeout(resolve, 200));
      return { originalBase, currentBase: document.baseURI, violations };
    });
    assert.equal(result.currentBase, result.originalBase);
    assert.ok(result.violations.includes('base-uri'));
    assert.ok(result.violations.includes('object-src'));
  }
});

test('carousel preview navigates mock players offline without changing the simulated mix', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, reducedMotion: 'reduce' });
  const errors = [];
  const remoteRequests = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (/^https?:/.test(request.url())) remoteRequests.push(request.url());
  });
  await page.goto(new URL('../visualizer/carousel-preview.html', import.meta.url).href);
  const selection = page.locator('#selection');
  assert.equal(await page.locator('.player').count(), 6);
  assert.match(await selection.textContent(), /1 ErAudio \/ Night Drive.*NOT AUDIBLE IN MIX/);
  const mixer = page.getByRole('button', { name: 'Bring mixer forward' });
  const mixerPosition = () => mixer.evaluate((element) => {
    const mixerRect = element.getBoundingClientRect();
    const stageRect = element.parentElement.getBoundingClientRect();
    return { x: mixerRect.x - stageRect.x, y: mixerRect.y - stageRect.y };
  });
  const initialPosition = await mixerPosition();
  const layers = await page.evaluate(() => {
    const mixer = document.querySelector('.mixer');
    const player = document.querySelector('.player.selected');
    return {
      overlap: mixer.getBoundingClientRect().bottom - player.getBoundingClientRect().top,
      mixerLayer: Number(getComputedStyle(mixer).zIndex),
      playerLayer: Number(getComputedStyle(player).zIndex),
      sideLayers: [1, 5].map((index) => Number(getComputedStyle(document.querySelectorAll('.player')[index]).zIndex)),
      rearLayer: Number(getComputedStyle(document.querySelectorAll('.player')[3]).zIndex),
    };
  });
  assert.ok(layers.overlap > 0);
  assert.ok(layers.playerLayer > layers.mixerLayer);
  assert.ok(layers.sideLayers.every((layer) => layer > layers.mixerLayer && layer < layers.playerLayer));
  assert.ok(layers.rearLayer < layers.mixerLayer);

  const normalWidth = (await mixer.boundingBox()).width;
  await mixer.click();
  assert.equal(await mixer.getAttribute('aria-pressed'), 'true');
  assert.ok((await mixer.boundingBox()).width > normalWidth * 1.5);
  assert.ok(await mixer.evaluate((element) => Number(getComputedStyle(element).zIndex)) > layers.playerLayer);
  await mixer.click();
  assert.equal(await mixer.getAttribute('aria-pressed'), 'false');
  await mixer.press('Space');
  assert.equal(await mixer.getAttribute('aria-pressed'), 'true');
  await mixer.press('Escape');
  assert.equal(await mixer.getAttribute('aria-pressed'), 'false');
  await mixer.press('Enter');
  await page.locator('.player.selected .player-select').click();
  assert.equal(await mixer.getAttribute('aria-pressed'), 'false');
  assert.match(await selection.textContent(), /1 ErAudio \/ Night Drive/);

  await mixer.click();
  await page.locator('#carousel-stage').hover({ position: { x: 10, y: 10 } });
  await page.mouse.wheel(0, 120);
  await page.waitForFunction(() => document.querySelector('#selection').textContent.includes('2 ErAudio'));
  assert.equal(await mixer.getAttribute('aria-pressed'), 'false');
  await page.mouse.wheel(0, -120);
  await page.waitForFunction(() => document.querySelector('#selection').textContent.includes('1 ErAudio'));
  const zoomPrevented = await page.locator('#carousel-stage').evaluate((element) => {
    const event = new WheelEvent('wheel', { deltaY: 120, ctrlKey: true, bubbles: true, cancelable: true });
    element.dispatchEvent(event);
    return event.defaultPrevented;
  });
  assert.equal(zoomPrevented, false);

  await page.getByRole('button', { name: 'Previous player' }).click();
  assert.match(await selection.textContent(), /6 ErAudio \/ Last Light/);
  assert.deepEqual(await mixerPosition(), initialPosition);
  await page.getByRole('button', { name: 'Next player' }).click();
  assert.match(await selection.textContent(), /1 ErAudio \/ Night Drive/);
  await page.getByRole('button', { name: /Select 4 ErAudio: Electric Current/ }).click();
  assert.match(await selection.textContent(), /4 ErAudio \/ Electric Current.*AUDIBLE IN MIX/);
  assert.equal(await page.locator('.player-select[aria-pressed="true"]').count(), 1);
  await page.keyboard.press('ArrowRight');
  assert.match(await selection.textContent(), /5 ErAudio \/ Distant Signals.*NOT AUDIBLE IN MIX/);
  assert.match(await page.locator('.player').nth(3).textContent(), /AUDIBLE IN MIX/);
  await page.locator('.player-select').nth(4).press('ArrowLeft');
  assert.match(await selection.textContent(), /4 ErAudio \/ Electric Current/);
  await page.locator('.player').nth(2).click({ position: { x: 10, y: 8 } });
  assert.match(await selection.textContent(), /3 ErAudio \/ After Hours/);

  await page.setViewportSize({ width: 360, height: 740 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.getByRole('button', { name: /Select 4 ErAudio: Electric Current/ }).click();
  assert.match(await selection.textContent(), /4 ErAudio \/ Electric Current/);
  assert.deepEqual(errors, []);
  assert.deepEqual(remoteRequests, []);
});

test('carousel adds and removes mock players from zero through twelve', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, reducedMotion: 'reduce', viewport: { width: 360, height: 740 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('dialog', (dialog) => dialog.accept());
  await page.goto(new URL('../visualizer/carousel-preview.html', import.meta.url).href);
  const add = page.getByRole('button', { name: '+ ADD ERAUDIO' });
  const remove = page.getByRole('button', { name: '- REMOVE SELECTED' });
  const selection = page.locator('#selection');
  const mixer = page.getByRole('button', { name: 'Bring mixer forward' });
  await mixer.click();
  for (let count = 7; count <= 12; count++) {
    await add.click();
    assert.equal(await page.locator('.player').count(), count);
    assert.equal(await page.locator('#mixer-channels .channel').count(), count);
    assert.match(await page.locator('#player-count').textContent(), new RegExp(`^${count} / 12`));
    assert.equal(await mixer.getAttribute('aria-pressed'), 'false');
    await mixer.click({ timeout: 3000 });
    assert.equal(await mixer.getAttribute('aria-pressed'), 'true');
  }
  await mixer.click();
  assert.equal(await add.isDisabled(), true);
  assert.match(await selection.textContent(), /12 ErAudio \/ First Light/);
  assert.equal(await page.locator('.player-select[aria-pressed="true"]').count(), 1);
  const frontLayers = await page.locator('.player').evaluateAll((cards) =>
    [11, 0, 10].map((index) => Number(getComputedStyle(cards[index]).zIndex)));
  assert.ok(frontLayers[0] > frontLayers[1] && frontLayers[0] > frontLayers[2]);
  await page.getByRole('button', { name: 'Next player' }).click();
  assert.match(await selection.textContent(), /1 ErAudio \/ Night Drive/);
  await page.getByRole('button', { name: 'Previous player' }).click();
  assert.match(await selection.textContent(), /12 ErAudio \/ First Light/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  await page.getByRole('button', { name: /Select 4 ErAudio: Electric Current/ }).click();
  await remove.click();
  assert.match(await selection.textContent(), /5 ErAudio \/ Distant Signals/);
  assert.match(await page.locator('#mixer-output').textContent(), /SILENT/);
  await add.click();
  assert.match(await selection.textContent(), /4 ErAudio \/ Electric Current.*AUDIBLE IN MIX/);
  assert.match(await page.locator('#mixer-output').textContent(), /04 AUDIBLE/);

  for (let count = 11; count >= 0; count--) {
    await remove.click();
    assert.equal(await page.locator('.player').count(), count);
    assert.equal(await page.locator('#mixer-channels .channel').count(), count);
  }
  assert.match(await selection.textContent(), /NO PLAYERS/);
  assert.equal(await remove.isDisabled(), true);
  assert.equal(await page.getByRole('button', { name: 'Previous player' }).isDisabled(), true);
  assert.equal(await page.getByRole('button', { name: 'Next player' }).isDisabled(), true);
  assert.equal(await add.isEnabled(), true);
  const wheelPrevented = await page.locator('#carousel-stage').evaluate((element) => {
    const event = new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true });
    element.dispatchEvent(event);
    return event.defaultPrevented;
  });
  assert.equal(wheelPrevented, false);
  await mixer.click();
  assert.equal(await mixer.getAttribute('aria-pressed'), 'true');
  await add.click();
  assert.equal(await mixer.getAttribute('aria-pressed'), 'false');
  assert.match(await selection.textContent(), /1 ErAudio \/ Night Drive/);
  assert.equal(await page.locator('.player-select[aria-pressed="true"]').count(), 1);
  await page.getByRole('button', { name: 'Next player' }).click();
  assert.match(await selection.textContent(), /1 ErAudio \/ Night Drive/);
  assert.deepEqual(errors, []);
});

test('carousel confirms removal only for a playing, audible mock player', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, reducedMotion: 'reduce' });
  const dialogs = [];
  let accept = false;
  page.on('dialog', async (dialog) => {
    dialogs.push({ type: dialog.type(), message: dialog.message() });
    if (accept) await dialog.accept();
    else await dialog.dismiss();
  });
  await page.goto(new URL('../visualizer/carousel-preview.html', import.meta.url).href);
  const remove = page.getByRole('button', { name: '- REMOVE SELECTED' });
  await remove.click();
  await page.getByRole('button', { name: /Select 3 ErAudio: After Hours/ }).click();
  await remove.click();
  assert.equal(await page.locator('.player').count(), 4);
  assert.deepEqual(dialogs, []);

  await page.getByRole('button', { name: /Select 4 ErAudio: Electric Current/ }).click();
  const name = page.getByRole('textbox', { name: 'Name for player 4' });
  await name.fill('Main Deck');
  await name.press('Enter');
  await remove.click();
  assert.deepEqual(dialogs, [{
    type: 'confirm',
    message: '4 Main Deck is playing and audible in the simulated mix. Remove it?',
  }]);
  assert.equal(await page.locator('.player').count(), 4);
  assert.match(await page.locator('#selection').textContent(), /4 Main Deck.*AUDIBLE IN MIX/);
  assert.match(await page.locator('#mixer-output').textContent(), /04 AUDIBLE/);

  accept = true;
  await remove.click();
  assert.equal(dialogs.length, 2);
  assert.equal(await page.locator('.player').count(), 3);
  assert.match(await page.locator('#mixer-output').textContent(), /SILENT/);
});

test('carousel titles keep their numbers while names are edited', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, reducedMotion: 'reduce' });
  await page.goto(new URL('../visualizer/carousel-preview.html', import.meta.url).href);
  await page.getByRole('button', { name: /Select 3 ErAudio: After Hours/ }).click();
  const name = page.getByRole('textbox', { name: 'Name for player 3' });
  const selection = page.locator('#selection');
  assert.equal(await name.inputValue(), 'ErAudio');
  assert.equal(await name.locator('..').locator('span').textContent(), '3');

  await name.fill('Deck <b>Three</b>');
  await name.press('ArrowLeft');
  assert.match(await selection.textContent(), /3 ErAudio \/ After Hours/);
  await name.press('Enter');
  assert.match(await selection.textContent(), /3 Deck <b>Three<\/b> \/ After Hours/);
  assert.equal(await selection.locator('b').count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Select 3 Deck <b>Three</b>: After Hours' }).count(), 1);
  assert.equal(await name.locator('..').locator('span').textContent(), '3');

  await name.fill('Unwanted');
  await name.press('Escape');
  assert.equal(await name.inputValue(), 'Deck <b>Three</b>');
  await name.fill('   ');
  await name.press('Enter');
  assert.equal(await name.inputValue(), 'Deck <b>Three</b>');
  assert.match(await page.getByRole('status').textContent(), /previous name was restored/);
  await page.getByRole('button', { name: '+ ADD ERAUDIO' }).click();
  assert.match(await selection.textContent(), /7 ErAudio \/ Northern Lights/);
  await page.getByRole('button', { name: '- REMOVE SELECTED' }).click();
  await page.getByRole('button', { name: 'Select 3 Deck <b>Three</b>: After Hours' }).click();
  assert.equal(await page.getByRole('textbox', { name: 'Name for player 3' }).inputValue(), 'Deck <b>Three</b>');
  assert.equal(await page.locator('.player.selected .player-name span').textContent(), '3');

  const secondName = page.getByRole('textbox', { name: 'Name for player 2' });
  await secondName.click({ timeout: 3000 });
  assert.match(await selection.textContent(), /2 ErAudio \/ Neon Horizon/);
  await secondName.fill('Deck Two');
  await page.locator('#carousel-stage').hover({ position: { x: 10, y: 10 } });
  await page.mouse.wheel(0, 120);
  await page.waitForFunction(() => document.querySelector('#selection').textContent.includes('3 Deck <b>Three</b>'));
  assert.equal(await page.getByRole('button', { name: 'Select 2 Deck Two: Neon Horizon' }).count(), 1);
  await page.getByRole('button', { name: '- REMOVE SELECTED' }).click();
  await page.getByRole('button', { name: '+ ADD ERAUDIO' }).click();
  assert.match(await selection.textContent(), /3 ErAudio \/ After Hours/);
});

test('standalone preview works offline, pauses and resumes, and changes band count', { timeout: 15000 }, async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ offline: true });
  const page = await context.newPage();
  const errors = [];
  const remoteRequests = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (/^https?:/.test(request.url())) remoteRequests.push(request.url());
  });
  await page.goto(new URL('../visualizer/preview.html', import.meta.url).href);
  const canvas = page.locator('#live-spectrum');
  await page.waitForFunction(() => {
    const canvas = document.querySelector('#live-spectrum');
    return canvas.width > 0 && canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
      .data.some((value, index) => index % 4 === 3 && value > 0);
  });
  await page.getByRole('button', { name: 'Pause' }).click();
  assert.equal(await page.getByRole('button', { name: 'Resume' }).getAttribute('aria-pressed'), 'true');
  await page.waitForTimeout(1600);
  const paused = await canvas.evaluate((element) => element.toDataURL());
  await page.waitForTimeout(250);
  assert.equal(await canvas.evaluate((element) => element.toDataURL()), paused);
  await page.getByRole('button', { name: 'Resume' }).click();
  await page.waitForFunction((previous) => document.querySelector('#live-spectrum').toDataURL() !== previous, paused);
  await page.locator('#preview-bands').evaluate((input) => {
    input.value = '512';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  assert.equal(await page.locator('#preview-band-value').textContent(), '512');
  assert.match(await canvas.getAttribute('aria-label'), /512 frequency bands/);
  await page.locator('#preview-bands').evaluate((input) => {
    input.value = '8';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  assert.equal(await page.locator('#preview-band-value').textContent(), '8');
  assert.match(await canvas.getAttribute('aria-label'), /8 frequency bands/);
  const colors = page.getByRole('checkbox', { name: 'Dynamic colors' });
  assert.equal(await colors.isChecked(), true);
  await colors.uncheck();
  await page.waitForFunction(() => {
    const canvas = document.querySelector('#live-spectrum');
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    let green = 0;
    for (let index = 0; index < data.length; index += 4) {
      if (data[index + 3] !== 255) continue;
      const [red, greenChannel, blue] = data.slice(index, index + 3);
      if (red > 240 && greenChannel > 240 && blue > 240) continue;
      if (red > 40 || greenChannel < 200 || blue > 40) return false;
      green++;
    }
    return green > 50;
  });
  await colors.check();
  const pixels = await page.evaluate(() => {
    const sample = document.createElement('canvas');
    sample.style.width = '512px';
    sample.style.height = '160px';
    document.body.append(sample);
    const context = sample.getContext('2d');
    const renderer = new ErAudioSpectrum(sample, context, 48000, 32768, 0);
    const bins = new Float32Array(16384).fill(-25);
    const render = (bands) => {
      renderer.draw(bins, bands, 0, false, 1);
      const { data } = context.getImageData(0, 0, 512, 160);
      let total = 0;
      for (let y = 4; y < 158; y++) {
        for (let x = 0; x < 512; x++) total += data[(y * 512 + x) * 4 + 3];
      }
      return {
        average: total / (512 * 154),
        columnGap: data[(8 * 512 + 32) * 4 + 3],
        rowGap: data[(16 * 512 + 16) * 4 + 3],
        block: data[(8 * 512 + 16) * 4 + 3],
      };
    };
    const result = { continuous: render(512), subtle: render(511), sparse: render(16) };
    renderer.draw(bins, 16, 0, false, 1, false, false);
    result.green = Array.from(context.getImageData(16, 104, 1, 1).data);
    renderer.draw(bins, 16, 0, false, 1, false, true);
    result.dynamic = Array.from(context.getImageData(16, 104, 1, 1).data);
    sample.remove();
    return result;
  });
  assert.equal(pixels.continuous.columnGap, 255);
  assert.ok(pixels.continuous.average - pixels.subtle.average < 2);
  assert.equal(pixels.sparse.columnGap, 0);
  assert.equal(pixels.sparse.rowGap, 0);
  assert.equal(pixels.sparse.block, 255);
  assert.ok(pixels.green[0] < 40 && pixels.green[1] > 200 && pixels.green[2] < 40 && pixels.green[3] === 255);
  assert.ok(pixels.dynamic[0] > 200 && pixels.dynamic[1] < 40 && pixels.dynamic[2] < 40 && pixels.dynamic[3] === 255);
  assert.deepEqual(errors, []);
  assert.deepEqual(remoteRequests, []);
});

test('drawn spectra respond to levels perpendicular to the line and expire after ten seconds', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(new URL('../visualizer/preview.html', import.meta.url).href);
  const result = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 100;
    const renderer = new ErAudioDrawnSpectrum(canvas, canvas);
    const paths = [];
    const colors = [];
    let path;
    const drawing = {
      save() {}, restore() {},
      beginPath() { path = []; },
      moveTo(x, y) { path.push([x, y]); },
      lineTo(x, y) { path.push([x, y]); },
      stroke() { paths.push(path); colors.push(this.strokeStyle); },
    };
    renderer.strokes.push({
      points: [{ x: 0.1, y: 0.5 }, { x: 0.9, y: 0.5 }],
      expiresAt: 10000,
    });
    renderer.draw(drawing, new Float32Array([1]), 9999, 1);
    const loud = paths.slice();
    const dynamicColors = colors.slice();
    paths.length = 0;
    colors.length = 0;
    renderer.draw(drawing, new Float32Array([1]), 9999, 1, false);
    const greenColors = colors.slice();
    paths.length = 0;
    renderer.strokes[0].points = [{ x: 0.2, y: 0.1 }, { x: 0.8, y: 0.9 }];
    renderer.draw(drawing, new Float32Array([0.5]), 9999, 1);
    const diagonal = paths.slice();
    paths.length = 0;
    renderer.strokes[0].points = [{ x: 0.1, y: 0.5 }, { x: 0.9, y: 0.5 }];
    renderer.draw(drawing, new Float32Array([0]), 9999, 1);
    const silent = paths.slice();
    paths.length = 0;
    renderer.draw(drawing, new Float32Array([1]), 10000, 1);
    return { loud, dynamicColors, greenColors, diagonal, silent, expired: paths, remaining: renderer.strokes.length };
  });
  assert.deepEqual(result.loud, [[[10, 50], [90, 50]], [[50, 75], [50, 25]]]);
  assert.deepEqual(result.dynamicColors, ['#c9fcff', 'hsl(280 100% 65%)']);
  assert.deepEqual(result.greenColors, ['hsl(120 100% 55%)', 'hsl(120 100% 55%)']);
  assert.deepEqual(result.diagonal, [[[20, 10], [80, 90]], [[40, 57.5], [60, 42.5]]]);
  assert.deepEqual(result.silent, [[[10, 50], [90, 50]]]);
  assert.deepEqual(result.expired, []);
  assert.equal(result.remaining, 0);
});

test('completed drawn spectra fade from five to ten seconds while active strokes stay visible', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(new URL('../visualizer/preview.html', import.meta.url).href);
  const result = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 100;
    const renderer = new ErAudioDrawnSpectrum(canvas, canvas);
    const alphas = [];
    const drawing = {
      save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {},
      stroke() { alphas.push(this.globalAlpha); },
    };
    const stroke = {
      points: [{ x: 0.1, y: 0.5 }, { x: 0.9, y: 0.5 }],
      expiresAt: Infinity,
    };
    renderer.strokes.push(stroke);
    const at = (now) => {
      alphas.length = 0;
      renderer.draw(drawing, new Float32Array([1]), now, 1);
      return [...alphas];
    };
    const active = at(12000);
    stroke.expiresAt = 10000;
    const beforeFade = at(4999);
    const full = at(5000);
    const halfway = at(7500);
    const almostGone = at(9999);
    const expired = at(10000);
    return { active, beforeFade, full, halfway, almostGone, expired };
  });
  assert.deepEqual(result.active, [0.9, 0.9]);
  assert.deepEqual(result.beforeFade, [0.9, 0.9]);
  assert.deepEqual(result.full, [0.9, 0.9]);
  assert.deepEqual(result.halfway, [0.45, 0.45]);
  assert.ok(result.almostGone.every((alpha) => alpha > 0 && alpha < 0.001));
  assert.equal(result.almostGone.length, 2);
  assert.deepEqual(result.expired, []);
});

test('minimum bands show whole lights at varying levels and sizes while maximum bands stay smooth', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(new URL('../visualizer/preview.html', import.meta.url).href);
  const result = await page.evaluate(() => {
    const sample = document.createElement('canvas');
    document.body.append(sample);
    const context = sample.getContext('2d');
    const levels = [0, 0.049, 0.051, 0.37, 0.86, 1];
    const mismatches = [];
    for (const [cssWidth, cssHeight, ratio] of [[512, 160, 1], [509, 157, 1], [509, 157, 2]]) {
      sample.style.width = `${cssWidth}px`;
      sample.style.height = `${cssHeight}px`;
      const renderer = new ErAudioSpectrum(sample, context, 48000, 32768, 0);
      const bins = new Float32Array(16384).fill(-90);
      renderer.draw(bins, 16, 0, false, ratio);
      levels.forEach((level, index) => {
        const band = index + 8;
        bins.fill(-90 + level * 65, renderer.bandEdges[band], renderer.bandEdges[band + 1]);
      });
      renderer.draw(bins, 16, 1, true, ratio);
      const { width, height } = sample;
      const step = width / 16;
      const preferredRowHeight = Math.max(2 * ratio, Math.min(16 * ratio, step * 0.75));
      const rowCount = Math.max(1, Math.round(height / preferredRowHeight));
      const rowHeight = height / rowCount;
      const { data } = context.getImageData(0, 0, width, height);
      levels.forEach((level, index) => {
        const band = index + 8;
        for (let row = 0; row < rowCount; row++) {
          for (const xPart of [0.2, 0.8]) {
            for (const yPart of [0.3, 0.7]) {
              const x = Math.floor((band + xPart) * step);
              const y = Math.floor(height - (row + 1 - yPart) * rowHeight);
              const alpha = data[(y * width + x) * 4 + 3];
              const expected = row < Math.round(level * rowCount) ? 255 : 0;
              if (alpha !== expected) mismatches.push({ cssWidth, cssHeight, ratio, band, row, x, y, alpha, expected });
            }
          }
        }
      });
    }

    sample.style.width = '512px';
    sample.style.height = '160px';
    const renderer = new ErAudioSpectrum(sample, context, 48000, 32768, 0);
    const bins = new Float32Array(16384).fill(-90 + 0.37 * 65);
    renderer.draw(bins, 512, 0, false, 1);
    const smooth = context.getImageData(8, 98, 1, 5).data;
    const smoothAlphas = Array.from({ length: 5 }, (_, index) => smooth[index * 4 + 3]);
    sample.remove();
    return { mismatches, smoothAlphas };
  });
  assert.deepEqual(result.mismatches, []);
  assert.deepEqual(result.smoothAlphas.slice(0, 2), [0, 0]);
  assert.ok(result.smoothAlphas[2] > 0 && result.smoothAlphas[2] < 255);
  assert.deepEqual(result.smoothAlphas.slice(3), [255, 255]);
});

test('minimum-band peak fills one white LED-sized rectangle', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(new URL('../visualizer/preview.html', import.meta.url).href);
  const colors = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.style.width = '512px';
    canvas.style.height = '160px';
    document.body.append(canvas);
    const drawing = canvas.getContext('2d');
    const renderer = new ErAudioSpectrum(canvas, drawing, 48000, 32768, 0);
    renderer.draw(new Float32Array(16384).fill(-25), 16, 0, false, 1);
    const pixel = (x, y) => Array.from(drawing.getImageData(x, y, 1, 1).data);
    const result = [pixel(2, 8), pixel(29, 8), pixel(0, 8), pixel(16, 24)];
    canvas.remove();
    return result;
  });
  assert.deepEqual(colors[0], [255, 255, 255, 255]);
  assert.deepEqual(colors[1], [255, 255, 255, 255]);
  assert.notDeepEqual(colors[2], [255, 255, 255, 255]);
  assert.notDeepEqual(colors[3], [255, 255, 255, 255]);
});
