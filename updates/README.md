# ErAudio updates

This folder owns update detection, the desktop update UI and playback handoff,
native download/installation, and release-feed tooling. Detection and desktop
downloads are automatic; refreshing the web player or installing a desktop
update always requires the user's action.

## Contents and integration

| File | Responsibility |
| --- | --- |
| [web.js](./web.js) | Compare the web player's build ID with the published build and reveal its refresh buttons. |
| [desktop.js](./desktop.js) | Native bridge, background checking, green **↻** update icon / **UPD !**, and retryable installation errors. |
| [playback.js](./playback.js) | Confirm installation, pause playback, persist recovery, and restore the listening session paused after restart. |
| [updates.css](./updates.css) | Web refresh buttons and desktop update-status styling. |
| [native.rs](./native.rs) | HTTPS download, size limit, signature verification, in-memory staging, and installer launch. |
| [commands.rs](./commands.rs) | Tauri commands for checking, reading the installed version, and installing a staged update. |
| [build-version.mjs](./build-version.mjs) | Generate ordered desktop versions from GitHub Actions runs and attempts. |
| [release-feed.mjs](./release-feed.mjs) | Generate the Windows x64 `latest.json` manifest from a signed installer. |
| [tests/](./tests/) | Release-feed/version tests, history-checkpoint tests, and native updater scenarios. |

Some integration must remain with the system it integrates:

- [index.html](../index.html) loads the shared update scripts before
  [app.js](../app.js). Like the existing player scripts, these are deferred
  classic scripts sharing the page's lexical scope. `playback.js` uses player
  state and helpers without copying the playback engine. Its function bodies
  run only after that state exists: `app.js` calls `initializeDesktopUpdates()`
  after player initialization, retries recovery when history accounts change,
  and settles recovery as resumed listening becomes durable.
- [history.js](../history.js) retains checkpoint storage and validation on
  `ListeningHistory`, where its IndexedDB transactions, queued writes, session
  accounting, and account boundaries are maintained.
- [desktop.js](../desktop/desktop.js) exposes the update bridge through
  `ErAudioDesktop` and schedules checks at startup and hourly. The
  [frontend preparation script](../desktop/scripts/prepare-frontend.mjs) loads
  this folder's `desktop.js` first and copies only runtime update assets.
- Tauri's [library](../desktop/src-tauri/src/lib.rs),
  [main](../desktop/src-tauri/src/main.rs), and
  [Cargo manifest](../desktop/src-tauri/Cargo.toml) reference the Rust files
  and test target here. [tauri.conf.json](../desktop/src-tauri/tauri.conf.json)
  keeps the updater public key, feed endpoint, and signed-version requirement.
- GitHub requires the [release workflow](../.github/workflows/desktop-attestation.yml)
  under `.github/workflows`. It calls the tooling here. The
  [desktop build script](../desktop/scripts/build.mjs) uses the version helper.
  The [site asset copier](../scripts/copy-site-assets.mjs) copies only web runtime
  update assets, not Rust sources, release tooling, or tests.
- Full player update journeys remain in
  [top-browser.test.mjs](../tests/top-browser.test.mjs), alongside shared player
  fixtures. [desktop-bridge.test.cjs](../desktop/tests/desktop-bridge.test.cjs)
  exercises the updater together with desktop initialization.

## Web updates

The site build inserts the deployment's Git commit SHA into the
`eraudio-build` meta tag and writes that SHA to `version.json`.
When playback starts, `checkForAppUpdate()` fetches the published file with
`cache: 'no-store'` and compares valid 40-character build IDs. Concurrent checks
are suppressed. A different build reveals green refresh arrows in the main
and TOP title bars; selecting either reloads the page. A failed check logs a
warning and can be retried on a later playback start.

There is no installer, signing key, or forced refresh for web updates. Local
builds without deployment metadata do not check.

## Desktop: check, verify, install, recover

1. **Check in the background.** Startup and hourly checks call
   `desktop_check_updates`. Tauri reads the configured beta feed:
   <https://github.com/angleton/ErAudio/releases/download/desktop-beta/latest.json>.
   The feed check has a 30-second timeout. On Windows, right-click the ErAudio
   taskbar icon and select **Check for updates** to check immediately. The
   manual check shares any check already in progress, reports when the app is
   up to date or a check fails, and offers the normal installation confirmation
   when a verified update is ready.
2. **Download and verify.** `UpdateStager` downloads the installer over HTTPS
   with a five-minute timeout and a 128 MiB limit. It verifies the signature
   using the app's configured public key, including the signed version.
   Verified bytes are kept in memory, not installed or written to a persistent
   download cache. Identical version/signature/URL checks reuse and reverify
   those bytes rather than downloading again.
3. **Offer, never force.** The green **↻** icon means the update is downloaded and
   verified. **UPD !** exposes the actual error on hover or keyboard focus.
   A temporary check/download failure retains a previously verified candidate;
   it remains available to install. Failed installer launch can be retried.
4. **Prepare after confirmation.** Selecting the ready update asks permission
   to pause and restart. A progress dialog prevents further interaction.
   Preparation stops speed ramps/nudges, waits for YouTube to confirm pause
   (up to five seconds), and records the final listening position.
   Local audio is paused directly.
5. **Save before exiting.** The account-specific history database stores a
   checkpoint containing the listening session and paused/cued playback
   metadata. A localStorage marker stores its ID, database name, target
   version, and original version. Installation is refused if storage fails,
   playback changes/resumes, history changes, or the account changes while
   preparing or writing. The native command also requires the same staged
   version the user confirmed.
6. **Hand off to Windows.** Tauri launches the per-user NSIS installer and
   exits ErAudio on successful launch. Its usual pre-launch hook hides the
   window even if launch fails, so ErAudio overrides that hook with a no-op to
   keep failure feedback usable. Windows releases process resources at exit;
   revisit this decision if tray icons or other explicit shutdown resources
   are added. Failure attempts to remove incomplete recovery data. If both
   cleanup operations fail, playback stays blocked with a restart warning.
7. **Restore paused.** On reopening, recovery accepts either the target
   version or the original version (installer cancellation), and only the
   matching history account. Sign in to that account if it did not reconnect.
   The account warning clears after recovery succeeds; unrelated warnings remain.
   Changed playback is not overwritten. YouTube is cued at its saved position
   and speed; local MP3/WAV files must be selected again before playing.
   File contents are not retained, and local identifiers are not sent to YouTube.

History is not deleted by updating, signing out, or canceling installation.
Recovery preserves counted sessions without double-counting and carries short,
not-yet-recorded listening spans across repeated restarts. Once resumed listening
is durably recorded, its recovery checkpoint is discarded. Deliberately choosing
different playback can also end recovery.

## How the signing key fits GitHub Actions

The updater key pair created for ErAudio establishes which desktop packages
existing installations will trust:

```text
Private updater key (GitHub Actions secret)
    -> Tauri signs the built installer and version -> installer.exe.sig
    -> release workflow verifies that signature -> publishes installer + feed
Public updater key (bundled in installed ErAudio)
    -> verifies downloaded installer + signed version -> permits installation
```

- **Private key:** the existing local key is kept outside the repository under
  `%LOCALAPPDATA%\ErAudio\update-signing\eraudio-updater.key`. Its contents must
  be configured by a repository administrator as the Actions repository secret
  `TAURI_SIGNING_PRIVATE_KEY`. A local filesystem path will not work on GitHub's
  runner. If the key is password-protected, also configure
  `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. The workflow supplies both only to the
  signed-build step.
- **Public key:** `plugins.updater.pubkey` in the Tauri configuration is safe
  to commit and distribute. The private secret must be the matching key, not a
  newly generated replacement.
- **Signature:** the `.sig` file is public and travels with the installer.
  Its text is also included in `latest.json`. `requireSignedVersion: true`
  binds the expected version to the signature, not just the feed's claim.
- **Continuity:** keep a secure, recoverable backup of the private key and its
  password. Losing the key prevents existing installations from accepting
  packages signed with a replacement. Do not regenerate it for each release.
  Key rotation requires a separate migration plan.

Never commit, publish, print, or paste the private key/password into logs,
release notes, this README, or chat. Configure it through your own authenticated
GitHub session; verification needs the public key, not access to the secret.

The updater key is **not** a Windows Authenticode certificate and **not** the
`GITHUB_TOKEN`. Updater signatures authenticate packages to ErAudio; GitHub
provenance attestations describe how an artifact was built; Windows code signing
identifies a publisher to Windows. The installer is not Windows code-signed.
None of these mechanisms establishes that an installer is malware-free.

## Building and publishing

The **Build and attest desktop installer** workflow checks `main` daily at
00:00 UTC. If the desktop-relevant files differ from the version currently in
the published beta update feed, it builds, verifies, attests, and publishes a
signed desktop update. Documentation-only, test-only, and preview-only changes
do not trigger a release. The detector's path list is in
[desktop-release-check.mjs](./desktop-release-check.mjs); update it when the
desktop build gains inputs outside the tracked paths. A missing or invalid feed
or release tag, or a published release outside `main`'s history, fails the
check rather than publishing. The next daily run retries. GitHub may delay
scheduled runs. The website and history worker retain their existing
push-triggered deployments.

The workflow can also be dispatched manually from `main`. Manual runs do not
require changes. Its inputs are intentionally separate:

| `updater` | `publish` | Result |
| --- | --- | --- |
| false | false | Build and attest an installer artifact without an updater signature; no release/feed changes. |
| true | false | Build, verify, attest, and upload a signed installer and signature as a workflow artifact. |
| true | true | Also publish the versioned prerelease and update the beta feed. |
| false | true | Rejected: publishing requires updater signing. |

For a signed published release, an authorized contributor can dispatch:

```powershell
gh workflow run desktop-attestation.yml --repo angleton/ErAudio --ref main -f updater=true -f publish=true
```

[build-version.mjs](./build-version.mjs) produces
`<configured-major>.<GITHUB_RUN_NUMBER>.<GITHUB_RUN_ATTEMPT>`; currently the major
is 2. Run/attempt components must be positive integers no larger than 65535.
A retry of an older run is still older than a newer run. Local builds retain the
configured version. [desktop/README.md](../desktop/README.md) describes local
MSVC-enabled builds and build-path privacy checks.

Before uploading, the workflow runs the native updater test executable in
release-verification mode against the actual installer, signature, configured
public key, and generated version. It attests the installer and records SHA-256
hashes; the publication job checks downloaded artifacts against those hashes.
It publishes a `desktop-<version>` prerelease containing the installer and
signature, then creates a manifest with `windows-x86_64`, the immutable versioned
installer URL, signature, version, notes, and publication timestamp.
The URL comes from the published release's asset metadata, not the local
installer filename: GitHub can normalize spaces in uploaded asset names.

The stable `desktop-beta` release hosts only the feed's `latest.json`.
Publishing rejects an equal/older version, backs up an existing feed, and
attempts to restore it if upload fails. If rollback also fails, inspect the
failed run and restore the previous feed manually. A published versioned release
alone does not make an update discoverable: the feed must reference it.
Release concurrency is serialized, with manual and scheduled runs queued rather
than replacing an already pending run.

Changing/rebuilding/code-signing the installer after updater signing or
attestation invalidates those results. Verify a downloaded installer's provenance:

```powershell
gh attestation verify 'path\to\ErAudio Desktop_setup.exe' -R angleton/ErAudio --signer-workflow angleton/ErAudio/.github/workflows/desktop-attestation.yml --source-ref refs/heads/main
```

## Validation and remaining installed-app checks

From the repository root:

```powershell
node --test updates\tests\release-feed.test.cjs updates\tests\history.test.mjs desktop\tests\desktop-bridge.test.cjs
node --test --test-name-pattern="desktop update|optional refresh" tests\top-browser.test.mjs
npm --prefix desktop run prepare:frontend
```

In an MSVC-enabled shell, also run:

```powershell
cargo test --manifest-path desktop\src-tauri\Cargo.toml --test updates --locked
cargo check --manifest-path desktop\src-tauri\Cargo.toml --bin eraudio-desktop --locked
```

Native scenarios use loopback fixtures and a public test signature, never the
production private key. Browser journeys cover confirmation/cancellation,
pause failure, checkpoint races, cleanup failure, account reconnection,
local-file reselection, and paused recovery without losing or double-counting
history. They cannot verify Windows installer UI or a real installed upgrade.

To check a published feed with the real production HTTPS clients and configured
public key, use this opt-in native test mode in an MSVC-enabled shell:

```powershell
$env:ERAUDIO_VERIFY_PUBLISHED_UPDATE_VERSION = '2.20.1'
cargo test --manifest-path desktop\src-tauri\Cargo.toml --test updates --locked
Remove-Item Env:\ERAUDIO_VERIFY_PUBLISHED_UPDATE_VERSION
```

It uses a mock app with an older version but the real configured feed, downloads
and verifies the published installer, and never starts or installs ErAudio.
It requires network access and the expected current feed version.

Beta 14 predates the install control and needs a manual upgrade to a newer signed
release before testing in-app installation. The first signed release,
[Desktop 2.20.1](https://github.com/angleton/ErAudio/releases/tag/desktop-2.20.1),
and its [beta update feed](https://github.com/angleton/ErAudio/releases/download/desktop-beta/latest.json)
are now published. The downloaded installer signature and expected version were
verified using the app's updater library, and its provenance was checked.
The opt-in production-client test also checked the live feed and downloaded and
verified its package over HTTPS.
The installed-app update journey remains unverified.
With the user's consent, test between two installed signed releases: accept an
update, reopen paused at the saved position/speed, verify history totals, cancel
the installer and reopen the original version, reconnect the matching account,
and reselect a local file. Do not stop a running dogfooding instance or publish
a release merely to run automated tests.
