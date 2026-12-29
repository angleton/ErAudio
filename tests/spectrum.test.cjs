const assert = require('node:assert/strict');
const test = require('node:test');
const SpectrumVisualizer = require('../visualizer/spectrum.js');

function fixture(options) {
  const canvas = { clientWidth: 320, clientHeight: 80, width: 0, height: 0 };
  const drawing = {
    lines: [],
    rectangles: [],
    dots: [],
    peaks: [],
    colors: [],
    fills: [],
    erasures: [],
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    clearRect() { this.lines = []; this.rectangles = []; this.dots = []; this.peaks = []; this.colors = []; this.fills = []; this.erasures = []; },
    createLinearGradient() { return { addColorStop: (position, color) => this.colors.push([position, color]) }; },
    beginPath() {},
    moveTo(x, y) { this.lines.push([x, y]); },
    lineTo(x, y) { this.lines.push([x, y]); },
    rect(x, y, width, height) { this.rectangles.push([x, y, width, height]); },
    closePath() {},
    fill() {
      if (this.globalCompositeOperation === 'destination-out') this.erasures.push(this.globalAlpha);
      else this.fills.push(this.fillStyle);
    },
    save() { this.saved = [this.globalAlpha, this.globalCompositeOperation]; },
    restore() { [this.globalAlpha, this.globalCompositeOperation] = this.saved; },
    arc(x, y) { this.dots.push([x, y]); },
    roundRect(x, y, width, height, radius) { this.peaks.push([x, y, width, height, radius]); },
  };
  return { canvas, drawing, visualizer: new SpectrumVisualizer(canvas, drawing, 32000, 64, 0, options) };
}

test('green mode preserves spectrum geometry and independent white peaks at every band count', () => {
  for (const bands of [8, 192, 512]) {
    const { drawing, visualizer } = fixture();
    const bins = Float32Array.from({ length: 32 }, (_, index) => index % 2 ? -80 : -25);
    visualizer.draw(bins, bands, 0, false, 1);
    const lines = drawing.lines.slice();
    const levels = Array.from(visualizer.bandLevels);
    assert.ok(new Set(drawing.colors.map(([, color]) => color)).size > 1);
    visualizer.draw(bins, bands, 0, false, 1, true, false);
    assert.deepEqual(drawing.lines, lines);
    assert.deepEqual(Array.from(visualizer.bandLevels), levels);
    assert.equal(drawing.colors.length, 0);
    assert.equal(drawing.fills[0], 'hsl(120 100% 55%)');
    assert.ok(drawing.fills.slice(1).every((color) => color === '#fff'));
    assert.ok(drawing.fills.length > 1);
    visualizer.draw(bins, bands, 0, false, 1, false, false);
    assert.deepEqual(drawing.fills, ['hsl(120 100% 55%)']);
    visualizer.draw(bins, bands, 0, false, 1, false, true);
    assert.ok(new Set(drawing.colors.map(([, color]) => color)).size > 1);
  }
});

test('idle sharing without listening history retains the original full-height sweep', () => {
  const { drawing, visualizer } = fixture({ idleStartup: true });
  const silence = new Float32Array(32).fill(-Infinity);
  visualizer.draw(silence, 512, 0, true, 1);
  assert.ok(visualizer.startupPeaks.every((peak) => peak === 1));
  assert.equal(drawing.lines[1][1], 0);
  visualizer.draw(silence, 512, 500, true, 1);
  assert.equal(drawing.lines[1][1], 40);
});

test('idle sharing starts a randomized profile and decays at the normal peak rate', () => {
  let randomCall = 0;
  const { drawing, visualizer } = fixture({
    idleStartup: true, startupProfile: { bass: 1, mid: 1, treble: 1 },
    random: () => (randomCall++ % 2 ? 0.99 : 0.5),
  });
  const silence = new Float32Array(32).fill(-Infinity);
  visualizer.draw(silence, 512, 0, true, 1);
  const startupPeak = visualizer.startupPeaks[0];
  assert.ok(startupPeak > 0 && startupPeak < 1);
  assert.equal(drawing.lines[1][1], 80 * (1 - startupPeak));
  assert.ok(drawing.dots.length > 0);
  assert.ok(visualizer.bandLevels.every((level) => level === 0));

  visualizer.draw(silence, 512, 500, true, 1);
  assert.ok(Math.abs(drawing.lines[1][1] - 80 * (1 - startupPeak / 2)) < 0.001);
  assert.ok(drawing.dots[0][1] > 0);
  visualizer.draw(silence, 512, 1000, true, 1);
  assert.equal(drawing.lines[1][1], 80);
  assert.ok(drawing.dots.length > 0);
  visualizer.draw(silence, 512, 1250, true, 1);
  assert.equal(drawing.dots.length, 0);
  visualizer.draw(silence, 16, 2000, true, 1);
  assert.equal(drawing.peaks.length, 0);

  const hiddenPeaks = fixture({
    idleStartup: true, startupProfile: { bass: 0.7, mid: 0.7, treble: 0.7 }, random: () => 1,
  });
  hiddenPeaks.visualizer.draw(silence, 16, 0, true, 1, false);
  assert.equal(hiddenPeaks.visualizer.bandTops[0], 80);
  assert.equal(hiddenPeaks.drawing.peaks.length, 0);
  const ordinary = fixture();
  ordinary.visualizer.draw(silence, 512, 0, false, 1);
  assert.equal(ordinary.drawing.lines[1][1], 80);
});

test('live audio or playback immediately replaces the idle startup sweep', () => {
  const { drawing, visualizer } = fixture({ idleStartup: true });
  const bins = new Float32Array(32).fill(-Infinity);
  visualizer.draw(bins, 512, 0, false, 1);
  bins.fill(-55);
  visualizer.draw(bins, 512, 100, false, 1);
  const actualLevel = 35 / 65;
  assert.ok(Math.abs(drawing.lines[1][1] - 80 * (1 - actualLevel)) < 0.001);
  assert.ok(Math.abs(visualizer.heldPeaks[0] - actualLevel) < 0.001);
  bins.fill(-Infinity);
  visualizer.draw(bins, 512, 200, false, 1);
  assert.equal(drawing.lines[1][1], 80, 'the sweep does not restart after sound stops');

  const silentPlayback = fixture({ idleStartup: true });
  silentPlayback.visualizer.draw(bins, 512, 0, false, 1);
  silentPlayback.visualizer.cancelIdleStartup();
  silentPlayback.visualizer.draw(bins, 512, 10, false, 1);
  assert.equal(silentPlayback.drawing.lines[1][1], 80);
  assert.equal(silentPlayback.drawing.dots.length, 0);

  let randomCall = 0;
  const trailingPeaks = fixture({
    idleStartup: true, startupProfile: { bass: 1, mid: 1, treble: 1 },
    random: () => (randomCall++ % 2 ? 0.99 : 0.5),
  });
  trailingPeaks.visualizer.draw(bins, 512, 0, false, 1);
  trailingPeaks.visualizer.draw(bins, 512, 1000, false, 1);
  assert.ok(trailingPeaks.visualizer.heldPeaks[0] > 2 / 65);
  bins.fill(-88);
  trailingPeaks.visualizer.draw(bins, 512, 1010, false, 1);
  assert.ok(Math.abs(trailingPeaks.visualizer.heldPeaks[0] - 2 / 65) < 0.001,
    'quiet audio also replaces synthetic peaks after the fill has finished falling');
});

test('listening-weighted titles infer a frequency profile without using local-file history', () => {
  const profile = SpectrumVisualizer.inferStartupProfile({
    videos: [
      { videoId: 'dance-track', title: 'Techno DJ Mix' },
      { videoId: 'rock-track', title: 'Classic Rock Live' },
      { videoId: 'file_A', title: 'Dance techno demo' },
    ],
    spans: [
      { videoId: 'dance-track', start: 0, end: 1800 },
      { videoId: 'rock-track', start: 0, end: 300 },
      { videoId: 'file_A', start: 0, end: 5000 },
    ],
  });
  assert.ok(profile.bass > profile.mid);
  assert.ok(profile.treble > profile.mid);
  assert.deepEqual(SpectrumVisualizer.inferStartupProfile({
    videos: [{ videoId: 'unknown', title: 'Unclassified song' }],
    spans: [{ videoId: 'unknown', start: 0, end: 1000 }],
  }), { bass: 0.7, mid: 0.7, treble: 0.7 });
  assert.equal(SpectrumVisualizer.inferStartupProfile(), null);
  assert.equal(SpectrumVisualizer.inferStartupProfile({ videos: [{ videoId: 'unplayed', title: 'Techno' }] }), null);
});

test('electronic startup profiles produce more peaks in bass and treble than mids', () => {
  const { visualizer } = fixture({
    idleStartup: true, startupProfile: { bass: 1, mid: 0.3, treble: 0.95 }, random: () => 0.5,
  });
  visualizer.draw(new Float32Array(32).fill(-Infinity), 16, 0, true, 1);
  assert.ok(visualizer.startupPeaks[0] > 0);
  assert.equal(visualizer.startupPeaks[8], 0);
  assert.ok(visualizer.startupPeaks[15] > 0);
});

test('pause holds the spectrum fill while its peak dot holds and falls', () => {
  const { drawing, visualizer } = fixture();
  const bins = new Float32Array(32).fill(-Infinity);
  bins[1] = -25;
  visualizer.draw(bins, 512, 0, false, 1);
  const fill = drawing.lines.slice();
  const initialY = drawing.dots[0][1];

  visualizer.draw(bins, 512, 100, true, 1);
  assert.deepEqual(drawing.lines, fill);
  assert.equal(drawing.dots[0][1], initialY);
  visualizer.draw(bins, 512, 300, true, 1);
  assert.deepEqual(drawing.lines, fill);
  assert.ok(drawing.dots[0][1] > initialY);
  visualizer.draw(bins, 512, 1600, true, 1);
  assert.deepEqual(drawing.lines, fill);
  assert.equal(drawing.dots.length, 0);
});

test('dense bands display narrow frequency bins and reset old peaks when the band count changes', () => {
  const { drawing, visualizer } = fixture();
  const bins = new Float32Array(32).fill(-Infinity);
  bins[1] = -25;
  visualizer.draw(bins, 512, 0, false, 1);
  assert.equal(drawing.rectangles.length, 0);
  assert.ok(drawing.dots.length > 1, 'empty narrow bands use the nearest frequency bin');
  bins.fill(-Infinity);
  visualizer.draw(bins, 16, 10, false, 1);
  assert.equal(drawing.dots.length, 0);
  assert.equal(drawing.peaks.length, 0);
});

test('LED gaps gradually appear below 512 bands and rows become larger', () => {
  const { drawing, visualizer } = fixture();
  const bins = new Float32Array(32).fill(-25);
  visualizer.draw(bins, 512, 0, false, 1);
  assert.equal(drawing.rectangles.length, 0);

  visualizer.draw(bins, 511, 10, false, 1);
  const subtle = drawing.erasures[0];
  assert.ok(subtle > 0 && subtle < 0.01);
  assert.equal(drawing.globalAlpha, 1);
  assert.equal(drawing.globalCompositeOperation, 'source-over');
  const denseRows = drawing.rectangles.filter(([, , width]) => width === 320).length;

  visualizer.draw(bins, 16, 20, false, 1);
  assert.equal(drawing.erasures[0], 1);
  assert.equal(drawing.rectangles.filter(([, , , height]) => height === 80).length, 15);
  assert.ok(drawing.rectangles.filter(([, , width]) => width === 320).length < denseRows);
  visualizer.draw(bins, 8, 30, false, 1);
  assert.equal(drawing.erasures[0], 1);
  assert.equal(drawing.rectangles.filter(([, , , height]) => height === 80).length, 7);
  assert.equal(drawing.peaks.length, 8);
});

test('peak markers progressively grow from dots to full rectangular lights', () => {
  const { drawing, visualizer } = fixture();
  const bins = new Float32Array(32).fill(-25);
  visualizer.draw(bins, 512, 0, false, 1);
  assert.ok(drawing.dots.length);
  assert.equal(drawing.peaks.length, 0);

  visualizer.draw(bins, 256, 10, false, 1);
  const [, , middleWidth, middleHeight, middleRadius] = drawing.peaks[0];
  assert.ok(middleWidth > 0 && middleHeight > 0 && middleRadius > 0);

  visualizer.draw(bins, 16, 20, false, 1);
  const [, , width, height, radius] = drawing.peaks[0];
  assert.equal(width, 17);
  assert.equal(height, 13);
  assert.equal(radius, 0);
  assert.ok(width > middleWidth && height > middleHeight);
  const top = drawing.peaks[0][1];
  visualizer.draw(bins, 16, 600, true, 1);
  assert.ok(drawing.peaks[0][1] > top, 'rectangular peaks continue falling while paused');
});

test('hiding decaying peaks preserves the fill and continues their decay', () => {
  for (const bands of [512, 16]) {
    const { drawing, visualizer } = fixture();
    const bins = new Float32Array(32).fill(-25);
    visualizer.draw(bins, bands, 0, false, 1);
    const fill = drawing.lines.slice();
    const initialY = bands === 512 ? drawing.dots[0][1] : drawing.peaks[0][1];
    visualizer.draw(bins, bands, 100, true, 1, false);
    assert.deepEqual(drawing.lines, fill);
    assert.equal(drawing.dots.length, 0);
    assert.equal(drawing.peaks.length, 0);
    visualizer.draw(bins, bands, 900, true, 1, false);
    visualizer.draw(bins, bands, 900, true, 1, true);
    const restoredY = bands === 512 ? drawing.dots[0][1] : drawing.peaks[0][1];
    assert.ok(restoredY > initialY, 'hidden peaks continue to fall while paused');
  }
});

test('varying band heights become flat-topped by the middle of the range', () => {
  const { drawing, visualizer } = fixture();
  const bins = Float32Array.from({ length: 32 }, (_, i) => i % 2 ? -25 : -80);
  visualizer.draw(bins, 256, 0, true, 1);
  const secondPath = 1 + 1 + 256 + 2;
  for (let band = 0; band < 256; band++) {
    const tops = drawing.lines.slice(secondPath + 1 + band * 3, secondPath + 4 + band * 3);
    assert.equal(tops[0][1], tops[1][1]);
    assert.equal(tops[1][1], tops[2][1]);
  }
});
