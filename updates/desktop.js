(() => {
  const invoke = window.__TAURI__?.core.invoke;
  if (!invoke) throw new Error('The desktop update integration is unavailable.');
  let updateCheckInFlight = null;
  let manualCheckInFlight = false;
  let updateVersion = null;
  let updateHandler = null;
  let updateInstalling = false;

  function showUpdateStatus(label, message, state = '') {
    let notice = document.querySelector('#desktop-update-status');
    if (!notice && !message) return;
    if (!notice) {
      notice = document.createElement('button');
      notice.id = 'desktop-update-status';
      notice.type = 'button';
      notice.className = 'tooltip-target';
      notice.setAttribute('aria-live', 'polite');
      notice.addEventListener('click', installVerifiedUpdate);
      document.querySelector('#account-controls').after(notice);
    }
    notice.hidden = !message;
    notice.setAttribute('aria-disabled', String(!updateVersion || !updateHandler || updateInstalling));
    notice.textContent = label;
    notice.dataset.state = state;
    notice.dataset.tooltip = message;
    notice.setAttribute('aria-label', message);
  }

  async function installVerifiedUpdate() {
    if (!updateVersion || !updateHandler || updateInstalling) return;
    updateInstalling = true;
    const notice = document.querySelector('#desktop-update-status');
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
  }

  function checkForUpdates() {
    if (updateCheckInFlight) return updateCheckInFlight;
    let checking;
    try {
      checking = invoke('desktop_check_updates');
    } catch (error) {
      checking = Promise.reject(error);
    }
    updateCheckInFlight = (async () => {
      try {
        const version = await checking;
        updateVersion = version || null;
        showUpdateStatus(version ? '↻' : '', version
          ? `Update available — select to install. Version ${version} is downloaded and verified.`
          : '', version ? 'available' : '');
        return { ok: true, version };
      } catch (error) {
        console.warn('Could not check for a desktop update.', error);
        showUpdateStatus('UPD !', `Could not check or download desktop updates: ${error}. ErAudio will retry in an hour.${updateVersion ? ' Select to install the previously verified update.' : ''}`);
        return { ok: false, error };
      } finally {
        updateCheckInFlight = null;
      }
    })();
    return updateCheckInFlight;
  }

  async function checkForUpdatesManually() {
    if (manualCheckInFlight) return;
    manualCheckInFlight = true;
    showUpdateStatus('UPD ...', 'Checking for desktop updates.');
    try {
      const result = await checkForUpdates();
      if (!result.ok) {
        window.alert(`Could not check or download desktop updates: ${result.error}.${updateVersion ? ' The previously verified update is still available from UPD !.' : ''}`);
      } else if (!result.version) {
        window.alert('ErAudio Desktop is up to date.');
      } else if (updateHandler) {
        await installVerifiedUpdate();
      } else {
        window.alert(`Desktop update ${result.version} is ready. Select the green circular arrow to install it.`);
      }
    } finally {
      manualCheckInFlight = false;
    }
  }

  window.ErAudioDesktopUpdates = {
    checkForUpdates,
    checkForUpdatesManually,
    appVersion() { return invoke('desktop_app_version'); },
    installUpdate(version) { return invoke('desktop_install_update', { version }); },
    setUpdateHandler(handler) {
      updateHandler = handler;
      const notice = document.querySelector('#desktop-update-status');
      if (notice) notice.setAttribute('aria-disabled', String(!updateVersion || !updateHandler || updateInstalling));
    },
  };
})();
