(() => {
  const invoke = window.__TAURI__?.core.invoke;
  if (!invoke) throw new Error('The desktop integration is unavailable.');

  function warn(error) {
    console.error('Desktop logging is unavailable.', error);
    let notice = document.querySelector('#desktop-log-warning');
    if (!notice) {
      notice = document.createElement('p');
      notice.id = 'desktop-log-warning';
      notice.setAttribute('role', 'alert');
      notice.textContent = 'Desktop logging is unavailable. Check that the installation logs folder is writable.';
      document.querySelector('.main-window').prepend(notice);
    }
  }

  function record(event) {
    invoke('desktop_event', { event }).catch(warn);
  }

  let updateCheckInFlight = false;
  function showUpdateStatus(label, message) {
    let notice = document.querySelector('#desktop-update-status');
    if (!notice && !message) return;
    if (!notice) {
      notice = document.createElement('span');
      notice.id = 'desktop-update-status';
      notice.className = 'tooltip-target';
      notice.tabIndex = 0;
      notice.setAttribute('role', 'status');
      document.querySelector('#account-controls').after(notice);
    }
    notice.hidden = !message;
    notice.textContent = label;
    notice.dataset.tooltip = message;
    notice.setAttribute('aria-label', message);
  }

  async function checkForUpdates() {
    if (updateCheckInFlight) return;
    updateCheckInFlight = true;
    try {
      const version = await invoke('desktop_check_updates');
      showUpdateStatus(version ? 'UPD READY' : '', version
        ? `Desktop update ${version} is downloaded and verified. Automatic installation is not available yet.`
        : '');
    } catch (error) {
      console.warn('Could not check for a desktop update.', error);
      showUpdateStatus('UPD !', 'Could not check or download desktop updates. ErAudio will retry in an hour.');
    } finally {
      updateCheckInFlight = false;
    }
  }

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
  };

  document.querySelector('.main-window > .title-bar').after(document.querySelector('#login-notice'));

  window.addEventListener('DOMContentLoaded', () => {
    const videoButton = document.querySelector('#btn-video');
    videoButton.setAttribute('aria-disabled', 'true');
    videoButton.setAttribute('aria-description', 'Video is always enabled in the desktop app.');
    videoButton.dataset.tooltip = 'Video is always enabled in the desktop app';
    invoke('desktop_frontend_ready').catch(warn);
    void checkForUpdates();
    window.setInterval(checkForUpdates, 60 * 60 * 1000);
  }, { once: true });
})();
