(() => {
  const invoke = window.__TAURI__?.core.invoke;
  if (!invoke) throw new Error('The desktop integration is unavailable.');
  const titlebar = document.querySelector('.main-window > .title-bar, #skin-menu > .title-bar');
  if (!titlebar) throw new Error('The desktop title area is unavailable.');

  function warn(error) {
    console.error('Desktop logging is unavailable.', error);
    let notice = document.querySelector('#desktop-log-warning');
    if (!notice) {
      notice = document.createElement('p');
      notice.id = 'desktop-log-warning';
      notice.setAttribute('role', 'alert');
      notice.textContent = 'Desktop logging is unavailable. Check that the installation logs folder is writable.';
      const mainWindow = document.querySelector('.main-window');
      if (document.documentElement.classList.contains('skin-active')) mainWindow.before(notice);
      else mainWindow.prepend(notice);
    }
  }

  function record(event) {
    invoke('desktop_event', { event }).catch(warn);
  }

  window.addEventListener('click', (event) => {
    const link = event.target.closest('a[data-desktop-link]');
    if (!link) return;
    event.preventDefault();
    const dialogError = link.closest('dialog')?.querySelector('.open-dialog-error');
    if (dialogError) dialogError.textContent = '';
    invoke('desktop_open_support_link', { link: link.dataset.desktopLink }).catch((error) => {
      const message = `Opening the link failed: ${error}`;
      console.warn(message);
      if (dialogError) dialogError.textContent = message;
      document.dispatchEvent(new CustomEvent('eraudio:external-link-error', { detail: message }));
    });
  });

  async function initializeTitlebar() {
    try {
      if (await invoke('desktop_titlebar_ready') !== true) {
        throw new Error('Native desktop title-area support is unavailable.');
      }
      titlebar.id = 'desktop-titlebar';
      titlebar.setAttribute('aria-description', 'Drag to move ErAudio. Double-click to maximize or restore. Right-click for the Windows window menu.');
      titlebar.setAttribute('role', 'banner');
      titlebar.setAttribute('aria-label', 'ErAudio desktop window title');
      document.body.prepend(titlebar);
      document.documentElement.classList.add('desktop-custom-frame');
      window.dispatchEvent(new Event('eraudio-desktop-titlebar-ready'));
    } catch (error) {
      console.warn('Could not initialize the desktop title area.', error);
      const notice = document.createElement('p');
      notice.id = 'desktop-titlebar-warning';
      notice.setAttribute('role', 'alert');
      notice.textContent = `The custom desktop title area is unavailable; the standard Windows title bar remains in use. ${error}`;
      document.body.prepend(notice);
      record('desktop_warning');
    }
  }

  const updates = window.ErAudioDesktopUpdates;
  if (!updates) throw new Error('The desktop update integration is unavailable.');

  let frontendReady = false;
  async function takeTaskbarUpdateRequest() {
    if (!frontendReady) return;
    try {
      const result = await invoke('desktop_take_taskbar_update_request');
      if (result.registration_error) {
        let notice = document.querySelector('#desktop-taskbar-warning');
        if (!notice) {
          notice = document.createElement('p');
          notice.id = 'desktop-taskbar-warning';
          notice.setAttribute('role', 'alert');
          document.querySelector('.main-window').prepend(notice);
        }
        notice.textContent = `The Windows taskbar update action is unavailable: ${result.registration_error}`;
      }
      if (result.requested) void updates.checkForUpdatesManually();
    } catch (error) {
      console.error('Could not receive the taskbar update request.', error);
      const notice = document.createElement('p');
      notice.id = 'desktop-taskbar-warning';
      notice.setAttribute('role', 'alert');
      notice.textContent = `Could not receive a Windows taskbar update request: ${error}`;
      document.querySelector('.main-window').prepend(notice);
    }
  }
  window.addEventListener('eraudio-taskbar-update-check', () => { void takeTaskbarUpdateRequest(); });

  window.ErAudioDesktop = {
    requiresVisiblePlayer: true,
    playbackState(state) {
      const event = { 0: 'playback_ended', 1: 'playback_playing', 2: 'playback_paused' }[state];
      if (event) record(event);
    },
    playbackError() { record('playback_error'); },
    audioCaptureSupported() { return invoke('desktop_capture_supported'); },
    startAudioCapture() { return invoke('desktop_capture_start'); },
    readAudioCapture(maxFrames) { return invoke('desktop_capture_read', { maxFrames }); },
    stopAudioCapture() { return invoke('desktop_capture_stop'); },
    googleSignIn(youtube, remember) { return invoke('desktop_google_sign_in', { youtube, remember }); },
    googleCommit() { return invoke('desktop_google_commit'); },
    googleRefresh() { return invoke('desktop_google_refresh'); },
    googleSignOut() { return invoke('desktop_google_sign_out'); },
    appVersion: updates.appVersion,
    installUpdate: updates.installUpdate,
    setUpdateHandler: updates.setUpdateHandler,
  };

  if (titlebar.parentElement === document.querySelector('.main-window')) {
    titlebar.after(document.querySelector('#login-notice'));
  }

  window.addEventListener('DOMContentLoaded', () => {
    frontendReady = true;
    void initializeTitlebar();
    invoke('desktop_frontend_ready').catch(warn);
    void updates.checkForUpdates();
    void takeTaskbarUpdateRequest();
    window.setInterval(updates.checkForUpdates, 60 * 60 * 1000);
  }, { once: true });
})();
