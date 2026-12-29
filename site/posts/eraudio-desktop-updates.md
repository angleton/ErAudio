---
title: "ErAudio Updates: From Refreshing a Web Page to Updating a Windows App"
date: 2026-12-29
description: Why desktop updates needed more than a refresh button, and how signing keys, automated releases, and paused playback recovery fit together.
---

If public and private keys are unfamiliar, [Cloudflare's introduction to public key cryptography](https://www.cloudflare.com/learning/ssl/how-does-public-key-encryption-work/) is a useful starting point. The short version for this story is that a publisher keeps a private key secret, while the application carries a matching public key that can check the publisher's digital signature. [Tauri's updater documentation](https://v2.tauri.app/plugin/updater/#signing-updates) explains how that applies specifically to desktop updates.

ErAudio already had an update experience on the web: notice that a newer version is available, show a refresh button, and let the listener decide when to reload. Bringing that same idea to the optional Windows desktop app turned out to involve much more than adding another button.

The goal was still simple: make updates easy without interrupting a listening session or putting its history at risk. Getting there meant connecting a signed release pipeline to an installer, then making sure the player could safely leave and come back.

## On the web, a restart means reloading the page

The browser downloads ErAudio's interface and JavaScript from the website. Publishing a newer version replaces the files served by that website; users do not have to uninstall or reinstall an application.

Our site build labels the web player with the Git commit that produced it and publishes a small version file. When playback starts, the player checks that file. If the published build is different from the one already open, green refresh arrows appear in the main player and listening-history title bars.

Selecting an arrow reloads the page and loads the published version. That is the web player's "restart": not restarting Windows or even the entire browser, and certainly not downloading another installer. The refresh remains optional, so a new deployment does not unexpectedly stop someone's music.

The desktop app is different. Its interface is bundled with a native Rust/Tauri application installed on the computer. Publishing the website cannot replace those installed files. A desktop update has to download a new package, verify it, and hand it to Windows to update the installation.

## The key we generated is about trust, not secrecy for the download

We generated an updater signing-key pair for ErAudio. The private key signs release packages; the matching public key is bundled in the desktop app so it can verify them before installation.

This is digital signing, not encrypting the installer to hide its contents. The installer and its signature are public downloads. Verification checks that the package matches a signature made with the trusted private key and has not changed since signing. We also require the signature to match the expected version, rather than trusting only the version written in the update announcement.

The private key must not go into the Git repository, the app, or a public release. For automated builds, the existing key belongs in a GitHub Actions repository secret named `TAURI_SIGNING_PRIVATE_KEY`, with a separate password secret if the key has one. The signed-build step receives those secrets and lets Tauri create the installer signature. The computer downloading the update needs only the public key.

One important lesson was that this is not a disposable key to regenerate for every release. Existing installations already trust its public counterpart. Losing the private key prevents them from accepting updates signed with a replacement, so a secure, recoverable backup matters.

There are also three different things that are easy to confuse:

- **Updater signing** lets ErAudio authenticate its update package.
- **GitHub provenance attestation** provides evidence about the workflow that built an installer.
- **Windows code signing** identifies a publisher to Windows.

Our updater signing does not make the installer Windows code-signed, and neither a signature nor an attestation guarantees that software is free of bugs or malware.

## A build artifact is not an update announcement

Another challenge was closing the gap between building an installer and making it discoverable by an installed app. A successful build alone does not tell ErAudio where to find its next version.

The release workflow now has separate choices for signing and publishing. It can produce a signed, verified installer as a workflow artifact without changing the live update feed. Publishing additionally creates a versioned GitHub prerelease with the installer and signature, then updates a small `latest.json` file on the stable desktop beta feed.

That feed tells the installed app which version is available, where its Windows installer lives, and which signature to verify. The workflow checks the actual package against the configured public key and generated version before uploading it. It also checks artifact hashes between the build and publication steps.

We replaced the need to manually advance desktop version numbers with a version derived from the GitHub Actions run number and retry attempt. That gives releases a predictable order. Publishing refuses to replace the feed with an equal or older version, and it backs up the previous feed and attempts to restore it if publication fails.

Those checks do not eliminate every possible outage. They do make failures explicit and reduce the chance that a successful-looking build leaves users pointing at the wrong package.

## Download automatically; install deliberately

The desktop source checks at startup and hourly, downloads in the background, and verifies the package without interrupting playback. **UPD READY** means the installer is downloaded and verified, not that ErAudio is about to restart itself.

The listener selects that control and confirms installation. Only then does ErAudio pause playback and prepare to exit. If a later update check fails temporarily, an already verified download remains available rather than being discarded. Download and installer-launch errors stay visible and can be retried.

We also encountered a subtle installer-handoff problem: Tauri's default pre-launch cleanup can hide the window before Windows successfully starts the installer. If launch fails, a hidden player is a poor place to explain the error. We adjusted that hook so ErAudio stays usable on launch failure instead of disappearing before it knows the handoff worked.

## Restarting must not lose the listening session

For an audio player, downloading the correct installer is only half the job. The other half is preserving what the listener was doing.

Before installation, ErAudio waits for playback to actually pause, records its final listening position, and saves a recovery checkpoint. That checkpoint includes the track, position, speed, and listening-history session. Recovery is tied to the same history account and the expected desktop version.

The pause confirmation matters: asking YouTube to pause is not the same as knowing it has paused. If confirmation or storage fails, or playback or the account changes while preparation is underway, installation is refused rather than carrying forward an unreliable checkpoint.

On reopening, the intended experience is paused playback at the saved position and speed. The listener presses Play when ready. If the Windows installer was canceled, the original version can recover that same paused session instead. If the account did not reconnect, ErAudio waits for the matching account rather than restoring private history into a different one.

Local MP3 and WAV files need an extra step: select the same file again. We preserve the listening session and position, not the audio file itself.

History continuity also had a less obvious edge case. A short listen might not yet be long enough to become a stored listening span. Recovery has to carry that unfinished span across repeated restarts, while a session already counted as a play must not be counted again. Updating, canceling installation, or signing out should not silently erase history.

## Testing the journey, and being honest about what remains

We exercised the work through browser-based user journeys and native updater scenarios: canceled confirmation, failed pause, corrupted downloads, the wrong signing key or version, account changes during storage writes, installer-launch failure, local-file reselection, and recovery without losing or double-counting listening time.

The focused tests pass, including eleven native updater scenarios. Since this post was first published, we configured the production signing secret and published the first updater-signed [Desktop 2.20.1 release](https://github.com/angleton/ErAudio/releases/tag/desktop-2.20.1) and its update feed. We downloaded the published installer and verified its signature, expected version, and provenance.
An opt-in native check also used the real HTTPS update feed and download clients to retrieve and verify that release, without installing or stopping the running player.

That final check caught one more practical problem: GitHub normalized spaces in the uploaded installer filename, while our first feed used its local filename. We corrected the feed and changed future publication to use the actual URL returned by GitHub. A signed package is not much use if the update announcement points at a nonexistent download.

Simulated browser and native tests are still not the same as watching a real Windows installer upgrade a running installation. That installed-app journey remains for dogfooding. Desktop beta 14 predates the new installation control; manually install 2.20.1 once to enable it. Future newer signed releases should then be offered inside ErAudio, with installation still requiring confirmation.

We organized the updater code and release tooling into a dedicated [updates folder and contributor guide](https://github.com/angleton/ErAudio/blob/main/updates/README.md), so the process and its remaining checks are easier to follow.

The biggest difference from the web is that desktop updating has to manage both trust and the lifetime of an installed process. The web player only needs a deliberate page refresh; the desktop player needs a verified package, a careful installer handoff, and a recoverable listening session. The browser-based [ErAudio player](/eraudio/) remains the simplest no-install option, while the desktop version works toward offering that same control over when an update interrupts the music.
