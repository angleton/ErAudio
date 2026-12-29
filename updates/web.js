const appBuildId = document.querySelector('meta[name="eraudio-build"]')?.content.trim() ?? '';
const appUpdateButtons = document.querySelectorAll('.update-available');
let appUpdateAvailable = false;
let appUpdateCheckInFlight = false;

async function checkForAppUpdate() {
  if (!/^[\da-f]{40}$/i.test(appBuildId) || appUpdateAvailable || appUpdateCheckInFlight) return;
  appUpdateCheckInFlight = true;
  try {
    const response = await fetch(`version.json?check=${Date.now()}`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Update check failed with HTTP ${response.status}.`);
    const version = await response.json();
    if (typeof version?.buildId !== 'string' || !/^[\da-f]{40}$/i.test(version.buildId)) {
      throw new Error('The published version file has an invalid build ID.');
    }
    if (version.buildId !== appBuildId) {
      appUpdateAvailable = true;
      appUpdateButtons.forEach((button) => { button.hidden = false; });
    }
  } catch (error) {
    console.warn('Could not check for an ErAudio update.', error);
  } finally {
    appUpdateCheckInFlight = false;
  }
}

appUpdateButtons.forEach((button) => button.addEventListener('click', () => window.location.reload()));
