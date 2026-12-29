(() => {
  const invoke = window.__TAURI__?.core.invoke;
  if (!invoke) throw new Error('The desktop update integration is unavailable.');
  let updateCheckInFlight = false;
  let updateVersion = null;
  let updateHandler = null;
  let updateInstalling = false;

  function showUpdateStatus(label, message) {
    let notice = document.querySelector('#desktop-update-status');
    if (!notice && !message) return;
    if (!notice) {
      notice = document.createElement('button');
      notice.id = 'desktop-update-status';
      notice.type = 'button';
      notice.className = 'tooltip-target';
      notice.setAttribute('aria-live', 'polite');
      notice.addEventListener('click', async () => {
        if (!updateVersion || !updateHandler || updateInstalling) return;
        updateInstalling = true;
        notice.setAttribute('aria-disabled', 'true');
        try {
          await updateHandler(updateVersion);
        } catch (error) {
          console.warn('Could not install the desktop update.', error);
          showUpdateStatus('UPD !', `Could not install desktop update: ${error}. Select to retry.`);
        } finally {
          updateInstalling = false;
          notice.setAttribute('aria-disabled', String(!updateVersion || !updateHandler));
        }
      });
      document.querySelector('#account-controls').after(notice);
    }
    notice.hidden = !message;
    notice.setAttribute('aria-disabled', String(!updateVersion || !updateHandler || updateInstalling));
    notice.textContent = label;
    notice.dataset.tooltip = message;
    notice.setAttribute('aria-label', message);
  }

  async function checkForUpdates() {
    if (updateCheckInFlight) return;
    updateCheckInFlight = true;
    try {
      const version = await invoke('desktop_check_updates');
      updateVersion = version || null;
      showUpdateStatus(version ? 'UPD READY' : '', version
        ? `Desktop update ${version} is downloaded and verified. Select to install.`
        : '');
    } catch (error) {
      console.warn('Could not check for a desktop update.', error);
      showUpdateStatus('UPD !', `Could not check or download desktop updates: ${error}. ErAudio will retry in an hour.${updateVersion ? ' Select to install the previously verified update.' : ''}`);
    } finally {
      updateCheckInFlight = false;
    }
  }

  window.ErAudioDesktopUpdates = {
    checkForUpdates,
    appVersion() { return invoke('desktop_app_version'); },
    installUpdate(version) { return invoke('desktop_install_update', { version }); },
    setUpdateHandler(handler) {
      updateHandler = handler;
      const notice = document.querySelector('#desktop-update-status');
      if (notice) notice.setAttribute('aria-disabled', String(!updateVersion || !updateHandler || updateInstalling));
    },
  };
})();
