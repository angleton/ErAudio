const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'desktop.js'), 'utf8');

function openDesktop(invoke) {
  const toggle = { clicks: 0, dataset: {}, click() { this.clicks++; },
    setAttribute(name, value) { this[name] = value; } };
  const loginNotice = {};
  const titleBar = { textContent: 'ErAudio', after(element) { this.next = element; },
    setAttribute(name, value) { this[name] = value; } };
  const notices = new Map();
  const accountControls = { after(element) { notices.set(element.id, element); } };
  const main = { prepend(element) { notices.set(element.id, element); } };
  const classes = new Set();
  const document = {
    body: { prepend(element) { notices.set(element.id, element); } },
    documentElement: { classList: {
      contains: (name) => classes.has(name), add: (name) => classes.add(name),
    } },
    querySelector(selector) {
      return {
        '#btn-video': toggle, '.main-window': main, '#account-controls': accountControls,
        '.main-window > .title-bar': titleBar, '#login-notice': loginNotice,
        '#desktop-log-warning': notices.get('desktop-log-warning'),
        '#desktop-update-status': notices.get('desktop-update-status'),
      }[selector];
    },
    createElement() {
      return { dataset: {}, setAttribute(name, value) { this[name] = value; } };
    },
  };
  const listeners = {};
  const timers = [];
  const window = {
    __TAURI__: { core: { invoke } },
    addEventListener(name, callback) { listeners[name] = callback; },
    dispatchEvent(event) { listeners[event.type]?.(event); },
    setInterval(callback, delay) { timers.push({ callback, delay }); },
  };
  const errors = [];
  const warnings = [];
  vm.runInNewContext(source, {
    window, document, Event, performance: { now: () => 100 },
    console: { error: (...args) => errors.push(args), warn: (...args) => warnings.push(args) },
  });
  return { window, toggle, titleBar, loginNotice, notices, errors, warnings, listeners, timers, classes };
}

test('desktop starts with the YouTube player visible and records allowed events', async () => {
  const calls = [];
  const desktop = openDesktop(async (...args) => {
    calls.push(args);
    return args[0] === 'desktop_titlebar_ready' ? true : undefined;
  });
  assert.equal(calls.length, 0);
  desktop.listeners.DOMContentLoaded();
  desktop.window.ErAudioDesktop.playbackState(1);
  desktop.window.ErAudioDesktop.playbackState(2);
  desktop.window.ErAudioDesktop.playbackState(0);
  desktop.window.ErAudioDesktop.playbackState(-1);
  desktop.window.ErAudioDesktop.playbackError();
  assert.equal(desktop.toggle.clicks, 0);
  assert.equal(desktop.toggle['aria-disabled'], undefined);
  assert.equal(desktop.titleBar.next, desktop.loginNotice);
  assert.deepEqual(calls.map(([command, args]) => [command, args === undefined ? args : JSON.parse(JSON.stringify(args))]), [
    ['desktop_titlebar_ready', undefined],
    ['desktop_frontend_ready', undefined],
    ['desktop_check_updates', undefined],
    ['desktop_event', { event: 'playback_playing' }],
    ['desktop_event', { event: 'playback_paused' }],
    ['desktop_event', { event: 'playback_ended' }],
    ['desktop_event', { event: 'playback_error' }],
  ]);
  await new Promise(setImmediate);
  assert.equal(desktop.notices.get('desktop-titlebar'), desktop.titleBar);
  assert.equal(desktop.titleBar.textContent, 'ErAudio');
  assert.equal(desktop.classes.has('desktop-custom-frame'), true);
});

test('title-area setup failure retains the native frame and shows an explicit warning', async () => {
  const calls = [];
  const desktop = openDesktop(async (command, args) => {
    calls.push([command, args]);
    if (command === 'desktop_titlebar_ready') throw new Error('unsupported WebView2 settings');
  });
  desktop.listeners.DOMContentLoaded();
  await new Promise(setImmediate);
  assert.equal(desktop.classes.has('desktop-custom-frame'), false);
  assert.equal(desktop.notices.has('desktop-titlebar'), false);
  const notice = desktop.notices.get('desktop-titlebar-warning');
  assert.equal(notice.role, 'alert');
  assert.match(notice.textContent, /standard Windows title bar remains.*unsupported WebView2 settings/);
  assert.ok(calls.some(([command, args]) => command === 'desktop_event' && args.event === 'desktop_warning'));
});

test('a logging failure visibly warns without preventing playback controls', async () => {
  const desktop = openDesktop(async () => { throw new Error('not writable'); });
  desktop.listeners.DOMContentLoaded();
  await new Promise(setImmediate);
  assert.equal(desktop.notices.get('desktop-log-warning').role, 'alert');
  assert.match(desktop.notices.get('desktop-log-warning').textContent, /logging is unavailable/i);
  desktop.window.ErAudioDesktop.playbackState(1);
  await new Promise(setImmediate);
  assert.ok(desktop.errors.length >= 1);
});

test('desktop checks on startup and hourly without interrupting playback or overlapping requests', async () => {
  const calls = [];
  let resolveCheck;
  let checks = 0;
  const desktop = openDesktop((command, args) => {
    calls.push([command, args]);
    if (command !== 'desktop_check_updates') return Promise.resolve(command === 'desktop_titlebar_ready' ? true : undefined);
    checks++;
    if (checks === 1) return new Promise((resolve) => { resolveCheck = resolve; });
    if (checks === 2) return Promise.reject(new Error('offline'));
    return Promise.resolve(null);
  });
  desktop.listeners.DOMContentLoaded();
  assert.equal(checks, 1);
  assert.equal(desktop.timers.length, 1);
  assert.equal(desktop.timers[0].delay, 3600000);
  desktop.window.ErAudioDesktop.playbackState(1);
  desktop.timers[0].callback();
  assert.equal(checks, 1);
  resolveCheck('0.1.1-beta.2');
  await new Promise(setImmediate);
  const notice = desktop.notices.get('desktop-update-status');
  assert.equal(notice.textContent, 'UPD READY');
  assert.match(notice['aria-label'], /0\.1\.1-beta\.2.*downloaded and verified.*installation is not available/i);
  assert.equal(notice.dataset.tooltip, notice['aria-label']);
  assert.equal(calls.some(([command]) => /install|restart/i.test(command)), false);
  desktop.timers[0].callback();
  await new Promise(setImmediate);
  assert.equal(notice.textContent, 'UPD !');
  assert.match(notice['aria-label'], /could not check or download.*retry/i);
  assert.match(notice['aria-label'], /offline/i);
  assert.equal(notice.dataset.tooltip, notice['aria-label']);
  desktop.timers[0].callback();
  await new Promise(setImmediate);
  assert.equal(checks, 3);
  assert.equal(notice.hidden, true);
  assert.equal(desktop.warnings.length, 1);
});
