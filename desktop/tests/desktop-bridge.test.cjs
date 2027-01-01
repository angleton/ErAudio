const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'desktop.js'), 'utf8');
const updateSource = fs.readFileSync(path.join(__dirname, '..', '..', 'updates', 'desktop.js'), 'utf8');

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
      return { dataset: {}, listeners: {}, setAttribute(name, value) { this[name] = value; },
        addEventListener(name, callback) { this.listeners[name] = callback; } };
    },
  };
  const listeners = {};
  const timers = [];
  const alerts = [];
  const window = {
    __TAURI__: { core: { invoke: async (...args) => {
      const result = await invoke(...args);
      return args[0] === 'desktop_take_taskbar_update_request' && result === undefined
        ? { requested: false, registration_error: null } : result;
    } } },
    alert(message) { alerts.push(message); },
    addEventListener(name, callback) { listeners[name] = callback; },
    dispatchEvent(event) { listeners[event.type]?.(event); },
    setInterval(callback, delay) { timers.push({ callback, delay }); },
  };
  const errors = [];
  const warnings = [];
  vm.runInNewContext(`${updateSource}\n${source}`, {
    window, document, Event, performance: { now: () => 100 },
    console: { error: (...args) => errors.push(args), warn: (...args) => warnings.push(args) },
  });
  return { window, toggle, titleBar, loginNotice, notices, errors, warnings, alerts, listeners, timers, classes };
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
    ['desktop_take_taskbar_update_request', undefined],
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

test('taskbar requests share an in-flight check and offer the verified update', async () => {
  let resolveCheck;
  let checks = 0;
  let pending = true;
  const desktop = openDesktop((command) => {
    if (command === 'desktop_titlebar_ready') return true;
    if (command === 'desktop_take_taskbar_update_request') {
      const requested = pending;
      pending = false;
      return { requested, registration_error: null };
    }
    if (command === 'desktop_check_updates') {
      checks++;
      return new Promise((resolve) => { resolveCheck = resolve; });
    }
  });
  const installs = [];
  desktop.window.ErAudioDesktop.setUpdateHandler(async (version) => { installs.push(version); });
  desktop.listeners.DOMContentLoaded();
  await new Promise(setImmediate);
  assert.equal(checks, 1);
  assert.equal(desktop.notices.get('desktop-update-status').textContent, 'UPD ...');
  resolveCheck('2.24.1');
  await new Promise(setImmediate);
  assert.deepEqual(installs, ['2.24.1']);
  assert.deepEqual(desktop.alerts, []);
});

test('manual update check identifies the available update control', async () => {
  const desktop = openDesktop((command) => {
    if (command === 'desktop_check_updates') return '2.24.1';
  });
  await desktop.window.ErAudioDesktopUpdates.checkForUpdatesManually();
  assert.equal(desktop.notices.get('desktop-update-status').textContent, '↻');
  assert.match(desktop.alerts[0], /Select the green circular arrow to install/);
});

test('taskbar checks report up-to-date and failures without installing', async () => {
  let pending = false;
  let failure = false;
  const desktop = openDesktop((command) => {
    if (command === 'desktop_titlebar_ready') return true;
    if (command === 'desktop_take_taskbar_update_request') {
      const requested = pending;
      pending = false;
      return { requested, registration_error: null };
    }
    if (command === 'desktop_check_updates') {
      if (failure) throw new Error('offline');
      return null;
    }
  });
  desktop.listeners.DOMContentLoaded();
  await new Promise(setImmediate);
  pending = true;
  desktop.window.dispatchEvent(new Event('eraudio-taskbar-update-check'));
  await new Promise(setImmediate);
  assert.match(desktop.alerts[0], /up to date/i);
  failure = true;
  pending = true;
  desktop.window.dispatchEvent(new Event('eraudio-taskbar-update-check'));
  await new Promise(setImmediate);
  assert.match(desktop.alerts[1], /could not check.*offline/i);
  assert.equal(desktop.notices.get('desktop-update-status').textContent, 'UPD !');
});

test('taskbar registration errors are visible', async () => {
  const desktop = openDesktop((command) => {
    if (command === 'desktop_titlebar_ready') return true;
    if (command === 'desktop_take_taskbar_update_request') {
      return { requested: false, registration_error: 'shell unavailable' };
    }
  });
  desktop.listeners.DOMContentLoaded();
  await new Promise(setImmediate);
  const warning = desktop.notices.get('desktop-taskbar-warning');
  assert.equal(warning.role, 'alert');
  assert.match(warning.textContent, /shell unavailable/);
});

test('a failed manual check preserves a previously verified update', async () => {
  let pending = false;
  let checks = 0;
  const desktop = openDesktop((command) => {
    if (command === 'desktop_titlebar_ready') return true;
    if (command === 'desktop_take_taskbar_update_request') {
      const requested = pending;
      pending = false;
      return { requested, registration_error: null };
    }
    if (command === 'desktop_check_updates') {
      if (++checks === 1) return '2.24.1';
      throw new Error('offline');
    }
  });
  const installs = [];
  desktop.window.ErAudioDesktop.setUpdateHandler(async (version) => { installs.push(version); });
  desktop.listeners.DOMContentLoaded();
  await new Promise(setImmediate);
  pending = true;
  desktop.window.dispatchEvent(new Event('eraudio-taskbar-update-check'));
  await new Promise(setImmediate);
  assert.match(desktop.alerts[0], /offline.*previously verified update/i);
  const notice = desktop.notices.get('desktop-update-status');
  assert.equal(notice['aria-disabled'], 'false');
  await notice.listeners.click();
  assert.deepEqual(installs, ['2.24.1']);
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
  assert.equal(notice.textContent, '↻');
  assert.equal(notice.dataset.state, 'available');
  assert.match(notice['aria-label'], /update available.*select to install.*0\.1\.1-beta\.2.*downloaded and verified/i);
  assert.equal(notice['aria-disabled'], 'true');
  const updates = [];
  desktop.window.ErAudioDesktop.setUpdateHandler(async (version) => { updates.push(version); });
  assert.equal(notice['aria-disabled'], 'false');
  await notice.listeners.click();
  assert.deepEqual(updates, ['0.1.1-beta.2']);
  assert.equal(notice.dataset.tooltip, notice['aria-label']);
  assert.equal(calls.some(([command]) => /install|restart/i.test(command)), false);
  desktop.timers[0].callback();
  await new Promise(setImmediate);
  assert.equal(notice.textContent, 'UPD !');
  assert.equal(notice.dataset.state, '');
  assert.match(notice['aria-label'], /could not check or download.*retry/i);
  assert.match(notice['aria-label'], /offline/i);
  assert.equal(notice.dataset.tooltip, notice['aria-label']);
  assert.equal(notice['aria-disabled'], 'false');
  await notice.listeners.click();
  assert.deepEqual(updates, ['0.1.1-beta.2', '0.1.1-beta.2']);
  desktop.timers[0].callback();
  await new Promise(setImmediate);
  assert.equal(checks, 3);
  assert.equal(notice.hidden, true);
  assert.equal(desktop.warnings.length, 1);
});

test('installation failure remains visible and the verified update can be retried', async () => {
  const desktop = openDesktop(async (command) => {
    if (command === 'desktop_titlebar_ready') return true;
    if (command === 'desktop_check_updates') return '2.20.1';
  });
  desktop.listeners.DOMContentLoaded();
  await new Promise(setImmediate);
  let attempts = 0;
  desktop.window.ErAudioDesktop.setUpdateHandler(async () => {
    attempts++;
    if (attempts === 1) throw new Error('installer unavailable');
  });
  const notice = desktop.notices.get('desktop-update-status');
  await notice.listeners.click();
  assert.equal(notice.textContent, 'UPD !');
  assert.match(notice['aria-label'], /installer unavailable.*retry/i);
  assert.equal(notice['aria-disabled'], 'false');
  await notice.listeners.click();
  assert.equal(attempts, 2);
});
