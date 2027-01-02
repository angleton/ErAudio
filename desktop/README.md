# ErAudio Desktop 2

The Rust/Tauri desktop app shares the browser player's interface and code. It
is an early beta and a work in progress. A YouTube sample has played in a local
installed test build, and desktop Google sign-in has succeeded. Player identity,
broader installed-app behavior, and incremental cross-device history sync still
need verification. The installer is not Windows code-signed. Continue using the
browser player for normal use.

The latest published installer is [Desktop 2.20.1](https://github.com/angleton/ErAudio/releases/tag/desktop-2.20.1);
[download the updater-signed Windows x64 installer](https://github.com/angleton/ErAudio/releases/download/desktop-2.20.1/ErAudio.Desktop_2.20.1_x64-setup.exe).

The **VID** button moves the video between its pane and a draggable floating
player without pausing. It starts at up to 480×270 when space permits;
minimize reduces it to 356×200.25 at 16:9, or 200×200 in narrow windows,
where YouTube may letterbox the video. Maximize returns it to the pane. In
the current source, drag the arrow at the video's bottom-right corner, or
focus it and use the arrow keys, to resize. Beta 8 places the arrow just
below the video instead.
In desktop windowed mode the floating video stays below the Windows title
area, so its title bar remains draggable and cannot cover the window controls.
Closing it pauses
YouTube playback. For local audio, **VID** instead hides or reopens the video
pane without pausing. Visualizer fullscreen keeps the floating video visible. Playback
pauses and temporarily hides the player while a modal dialog is open. **API SETUP**
opens without a modal and stays away from the video when space permits. If it
must pause playback for lack of space, closing it as the next interaction resumes
the same video only if the player is visible again. The video
floats automatically if its pane scrolls mostly out of view. Playback pauses if
the player cannot be kept visible or the window is minimized. Starting playback brings the
video into view; an automatic next track is cued rather than played if the
player is not sufficiently visible. A local installed test confirmed that
minimizing pauses playback and restoring leaves it paused. Other visibility
cases still require installed-app verification, and these safeguards do not
establish overall YouTube policy compliance.

## Desktop 2 title area

Desktop 2 reuses the player's title row as a single slim solid-color title area
above all ErAudio panels. **ErAudio** appears once at its top-left, followed by
the existing sign-in, update, API setup, and help controls. Those controls remain
clickable; the ErAudio label and empty title-area space can be dragged. Only
interactive controls, not their full-width layout containers, opt out of
dragging. On Windows 11, the row and native caption-button area share the same
solid dark gray (`#27272f`), rather than showing different backgrounds. Native
button hover and pressed feedback remain unchanged. Windows still owns the
minimize, maximize/restore, and close buttons at its outer
top-right corner; they affect the whole app, not an individual panel. Drag the
title area to move the app, double-click to maximize/restore, or right-click
for the Windows system menu. Native resizing, keyboard window shortcuts, and
the Windows 11 maximize-button Snap flyout remain Windows responsibilities.
Panel buttons are labeled **Collapse ... panel** and affect only their panel.
When **TOP** is open in windowed mode, its collapse button sits immediately
left of the Windows controls and remains available while scrolling.
The floating video player's size controls still affect only that video.

The desktop window can be resized down to 480×310 logical pixels: wide enough
to retain the title-area controls and tall enough for a 275×116 classic player
above the smallest floating video. At smaller sizes, other panels may require scrolling or a larger window.

The title-area ErAudio logo opens the GitHub documentation in the default browser.
**ABOUT** contains the description and Privacy Policy link; desktop support
links also open in the default browser. Errors remain visible until dismissed.

The content scrolls beneath the fixed title area, including when ErAudio
brings the video into view. Its regular-width scrollbar uses a dark track,
lighter draggable thumb, and native up/down scroll buttons.
Mouse-wheel scrolling remains available. Hover or keyboard-focus **UPD !** to
read the update failure, including its actual error reason; the title area
does not add a competing browser hover tooltip.
Right-click the ErAudio icon on the Windows taskbar and select **Check for
updates** to check immediately. ErAudio reports the result and asks before
installing an available, verified update. Checking does not itself pause playback.
Desktop releases are checked daily at 00:00 UTC and published only when
desktop-relevant files differ from the current update feed's release.

The title area and its controls stay outside the skin menu when a classic skin
is applied, without replacing the skin's own artwork. Default main
pane resizing is retained, while classic skins retain their intended dimensions.
The implementation uses DWM's native caption buttons and WebView2's draggable
regions rather than HTML replacements for Windows controls. The WebView host
is clipped only beneath the native caption buttons so it cannot cover them.
If DWM does not identify a maximized caption button, hit testing falls back to
the button bounds reported by Windows.
If native title-area initialization fails, a visible warning explains the
failure and the standard Windows title bar remains available.

From the repository root, run the focused automated checks with:

```powershell
node --test desktop\tests\desktop-bridge.test.cjs desktop\tests\build-privacy.test.cjs
node --test --test-name-pattern="^desktop floats VID" tests\top-browser.test.mjs
cargo test --manifest-path desktop\src-tauri\Cargo.toml --bin eraudio-desktop titlebar --locked
```

Native testing also needs a visible Windows window: check the caption buttons
both restored and maximized, dragging, double-click, edge/corner resizing,
right-click/Alt+Space, and the Windows 11 Snap flyout. Browser mocks alone
cannot verify those OS interactions.

## Uninstalling and backing up history

The uninstaller's data-deletion option is unchecked by default. Leave it
unchecked to keep the local WebView profile, including listening history,
saved locations, and settings, for a later reinstall. Selecting it deletes
that local data; history already synced to your account is not deleted.
History that has not synced is only available locally. When keeping the data,
the interactive uninstaller shows its location under `%LOCALAPPDATA%` and
explains that reinstalling under the same Windows account can use it again.
Sign back in to the same ErAudio account to access that account's history.
This keeps the profile in place; it does not create a separate backup. The
profile can also contain other personal app data, so consider that on shared
computers.

The updated uninstaller asks for confirmation before interactive deletion.
The currently installed uninstaller will not include these messages until this
version is installed. An explicit `/DELETEAPPDATA` switch in silent or passive
mode deletes local data without an interactive confirmation.

Before deleting local data, open ErAudio, select **TOP**, and use **EXPORT**
to save a JSON backup outside the app's data folder. Verify the downloaded
file before uninstalling. **IMPORT** can restore an exported history later.
An export covers the currently active history: signed-out local history and
each signed-in account's history are separate, so export each one you want
to keep. Saved locations are not included in the listening-history backup.
To keep them, select each video with saved locations and use the separate
**EXPORT LOCATIONS** control for that video.

## Development and builds

To run the desktop app from source on Windows, even when it is not installed,
you need Rust, Node.js, the MSVC C++ build tools, and WebView2. From the
repository root, install the desktop dependencies once:

```powershell
npm --prefix desktop ci
```

Then start the app from PowerShell. For example, with the repository at
`C:\ErAudio` and Visual Studio 18 Build Tools installed at the path shown:

```powershell
& $env:ComSpec /c 'call "C:\Program Files (x86)\Microsoft Visual Studio\18\BuildTools\VC\Auxiliary\Build\vcvars64.bat" >nul && cd /d C:\ErAudio\desktop && npm run dev'
```

Adjust both paths for your installation. With this form, keep the MSVC setup
and `npm run dev` in the same command: the child process's environment changes
do not carry over to PowerShell. Leave the terminal open while using the app;
press **Ctrl+C** there to stop the development process.

The `dev` script uses `tauri dev --no-dev-server`. This serves the bundled
frontend through the desktop origin rather than Tauri's localhost development
server, so desktop authentication and capture use the same origin as the
installed app. Close any running desktop instance before starting another.
The development app uses the same local profile as the installed app, including
its listening history.

To build a signed release installer, run the following from the repository
root in an MSVC-enabled PowerShell:

```powershell
cd desktop
npm ci
$env:TAURI_SIGNING_PRIVATE_KEY = Join-Path $env:LOCALAPPDATA 'ErAudio\update-signing\eraudio-updater.key'
npm run build
Remove-Item Env:\TAURI_SIGNING_PRIVATE_KEY
```

The release build needs ErAudio's private update-signing key and produces a
per-user NSIS installer and its signature under
`desktop\src-tauri\target\release\bundle\nsis\`. It remaps local build paths
and checks the executable for those paths; do not distribute the installer if
this check fails. The checked build currently supports only the default target
and no additional build arguments. Never commit or share the private key; keep
a secure, recoverable backup. Losing it prevents existing installations from
accepting updates signed by a replacement. Update signing is separate from
Windows code signing.

See [updates and release signing](../updates/README.md) for how this key becomes
the GitHub Actions signing secret, how the bundled public key verifies releases,
and how to publish the update feed.

The app writes bounded local JSONL diagnostics to a `logs` folder next to its
executable; these logs exclude credentials, audio, and listening-history
details. Logging failures during startup and playback are displayed in the app.

On Windows the prototype requests exclusive access to its WebView2 profile for
audio isolation. If the profile cannot be opened, startup reports an error
instead of using a shared profile. Experimental process-loopback capture starts
automatically in current debug and release builds for the visualizer and BPM.
It analyzes the app's player audio locally, without recording or uploading it,
and does not capture all system audio. A device-backed test verifies isolation between
two synthetic audio processes. An opt-in integration test also exercises a
local WAV in the actual desktop WebView, checks that the spectrum responds,
and checks that an independent browser's tone is excluded. It can optionally
test a real, visible YouTube player and check isolation after pausing. It does
not cover audio-device changes, which still need dogfooding. The desktop app
does not fall back to browser screen or tab sharing. Capture stops if its
visualizer stops reading audio for 30 seconds; it can then be retried.

To rerun the process isolation test from the repository root in an MSVC-enabled
PowerShell, use the following command. It briefly plays two quiet test tones
through the default Windows audio output:

```powershell
cargo test --manifest-path desktop\src-tauri\Cargo.toml --lib --locked capture::tests::captures_only_the_selected_process_when_another_process_is_playing -- --ignored
cargo test --manifest-path desktop\src-tauri\Cargo.toml --lib --locked capture::tests::stops_when_the_target_exits_and_captures_a_replacement_process -- --ignored
```

To run the desktop WebView test, first close any running ErAudio desktop app.
It builds no installer and uses a temporary profile, not your listening history.
It launches the debug app and a separate Chromium browser and briefly plays
two quiet generated tones through the default Windows output. It requires the
repository's Node dependencies, the desktop build prerequisites, and a working
audio output. From an MSVC-enabled PowerShell at the repository root:

```powershell
npm --prefix desktop run prepare:frontend
cargo build --manifest-path desktop\src-tauri\Cargo.toml --locked
$env:ERAUDIO_DESKTOP_CAPTURE_INTEGRATION = '1'
node --test desktop\tests\desktop-capture-integration.test.cjs
Remove-Item Env:\ERAUDIO_DESKTOP_CAPTURE_INTEGRATION
```

For an additional online YouTube check, set
`$env:ERAUDIO_DESKTOP_CAPTURE_YOUTUBE_ID` to the 11-character ID of an
embeddable video with audible audio before running the test, then remove that
environment variable afterward. The test plays the video at low volume and
requires it to remain visible. Internet access and YouTube availability are
required. To test a release executable instead, first build it with
`cargo build --manifest-path desktop\src-tauri\Cargo.toml --release --locked`
and set `$env:ERAUDIO_DESKTOP_CAPTURE_BUILD = 'release'` before running the
test; remove that environment variable afterward.

## Desktop updates

The current source checks its beta update feed at startup and hourly. It
downloads and verifies updates in the background without interrupting playback.
Select the green **↻** update icon and confirm to pause playback, save its position and
listening session, and start the installer. ErAudio reopens paused; press Play
to continue. Updates are never installed without confirmation. **UPD !** shows
the error on hover or keyboard focus; a previously verified update remains
available to retry.

History recovery is tied to the account and version that prepared it. If the
account does not reconnect automatically, sign in to that same account before
starting different playback. For a local MP3 or WAV, select the same file again
when prompted to play; files themselves are not retained across restarts. If
the installer is canceled, reopen ErAudio to recover the paused session.
If playback or the account changes before recovery completes, ErAudio reports
the conflict rather than restoring into the wrong session.

The published beta 14 does not include this installation control. Install a
newer release manually first. Desktop 2.20.1 includes it, and its signed beta
update feed is now published. The downloaded installer signature and version
have been verified with the app's updater library, and its provenance has been
checked. The actual installed-app update journey has not yet been verified.

Updater code and dedicated tests live in [updates/](../updates/README.md).
Its README explains download verification, playback/history recovery, installer
handoff, the GitHub Actions private signing-key secret, generated versions,
provenance verification, publication/rollback, and automated and installed-app
checks.
