---
title: "ErAudio Desktop: Bringing the Web Player to Windows"
date: 2026-12-22
description: Bringing ErAudio to Windows, and the work of keeping YouTube's player visible in the desktop beta.
draft: true
pinned: true
---

ErAudio began as a browser-based YouTube player inspired by Winamp and Pitchfork: open a page, start listening, and have fine-grained control over playback speed without installing an app or extension. Along the way it grew a DJ pane, listening history, and a live visualizer. The browser remains the easiest way to use it, and that is not changing.

The next step is an optional Windows desktop beta. It has been a much more interesting project than simply putting a window around the website. A surprising amount of the work went into a deceptively simple question: how do you build an audio-first player while respecting YouTube's requirements for showing the video?

## Why a desktop version?

The web player already does a lot of what I want. But a desktop version opens the door to a different kind of integration with Windows, while keeping the familiar ErAudio experience. I did not want that to come at the cost of the browser version or turn it into a separate product that has to be maintained twice.

The approach we chose is to reuse the existing HTML, CSS, and JavaScript for the interface and player, and add a native host where the desktop needs one. [Tauri](https://tauri.app/) provides the desktop application shell and Windows WebView2 integration; the native side is written in Rust. Tauri's asynchronous runtime uses [Tokio](https://tokio.rs/), and the native test suites use Tokio as well. Rust is doing the desktop-specific work rather than replacing the entire web player, so improvements to the shared interface can benefit both versions.

## Making room for YouTube

I spent a lot of time working through YouTube's player requirements and what they meant for ErAudio's interface. ErAudio is designed around listening, but it uses YouTube's embedded video player. That distinction matters: an audio-first layout cannot treat the video as something to quietly hide away while playback continues.

The [embedded-player requirements](https://developers.google.com/youtube/terms/required-minimum-functionality) say, among other things, that the player cannot be obscured by overlays, must meet a minimum size, and must be sufficiently visible before automatic playback starts. YouTube's [developer policies](https://developers.google.com/youtube/terms/developer-policies) also matter beyond the shape of the player. I wanted to take those rules seriously rather than treat visibility as an afterthought.

Finding a design that worked took several attempts. An early desktop approach added a separate video above the main player, but that duplicated the **VID** pane ErAudio already had. We considered putting the video behind the visualizer, then placing them side by side. The overlay idea conflicted with the player requirements, and the alternatives had to fit the existing, resizable interface without turning the desktop app into an entirely different player.

For the desktop beta, the simpler answer is to use the existing **VID** pane and keep it open. Its button cannot hide it on desktop. Playback pauses when the app detects certain situations that make the player unavailable or insufficiently visible, including an open dialog, scrolling most of the player out of view, or minimizing the window. Starting playback brings the video into view. If the next track cannot start with the player sufficiently visible, it is cued instead of playing automatically.

The browser version also starts with **VID** open. There, it can still be hidden, but doing so pauses playback; pressing Play opens it again. I initially hoped the video could be optional without interrupting the music. After looking more closely at the requirements, I decided it was better to make that trade-off explicit.

These are safeguards, not a claim that every visibility case or YouTube policy question is settled. Minimizing was checked in an installed desktop test, but other installed-app visibility cases, the player's identity, and broader policy questions still need review. The web player's background-tab behavior also needs separate attention.

## The tricky part: listening to the right audio

The browser's live visualizer and automatic BPM detection use permission to share audio from the ErAudio tab. A desktop WebView is not automatically equivalent to a browser tab, and prompting someone to share their screen just to use a desktop player is not the experience I want.

We investigated capturing audio from the app's own WebView2 process tree instead. The important word is *own*: capturing all system audio could include a call, another player, or anything else running on the computer. A single-instance application is useful, but by itself it is not proof that a process belongs exclusively to ErAudio. The capture path needs its own checks and must fail closed if isolation cannot be established.

That work is not finished or verified yet. Until it is, the desktop prototype does not fall back to screen or tab sharing, and its visualizer and automatic BPM are unavailable. The browser player continues to offer those features through its existing permission flow.

## The same listening history, with a choice about sign-in

I wanted listening time in the browser and on the desktop to combine under the same Google account, not create two unrelated histories. The desktop sign-in work uses the system browser rather than asking for a Google password in the app. It also asks whether to stay signed in on the Windows account: a trusted personal computer and a shared computer do not call for the same default.

For a persistent sign-in, the design uses Windows Credential Manager. A session-only sign-in keeps the relevant native credentials in memory instead. Desktop Google sign-in has succeeded in an installed test, but the full cross-device history journey still needs end-to-end verification.

Signing out should not silently delete listening history, and uninstalling should not make it unexpectedly disappear. The desktop uninstaller keeps local history by default, explains where it remains, and requires a deliberate choice and confirmation to delete it. In an isolated test, a synthetic history survived an uninstall and reappeared after reinstalling. Keeping that data on the computer is not the same as making a separate backup, so ErAudio also offers history export.

## Updates should respect what is playing

An installer is only the beginning of a desktop app. Updates need to be trustworthy, and I do not want them restarting the player in the middle of a set. We settled on checking for updates at startup and periodically, downloading them in the background, and aiming to apply them while playback is paused.

The prototype can download and verify a signed update, but automatic installation is deliberately disabled for now. A Windows installer may have to close the app, so the remaining work includes restoring the video, position, playback state, and speed, as well as preserving the listening-history session without counting a play twice. That needs to work across sign-in choices and failures, not just in the happy path. The update feed and the full install-and-restore journey still need to be completed and tested.

Update signing also led to a practical lesson about keys: the private signing key belongs to the publisher, not to everyone who installs ErAudio. It needs a secure backup because existing installations must be able to verify future updates. It is separate from Windows code signing.

## Testing the installer, not just the code

We built a per-user Windows installer and exercised a prototype with a YouTube sample, but that is not the same as proving a release is ready. Some of the most useful testing came from looking at the installer itself. One inspection found a local Windows username embedded in a build path that an earlier check had missed. We adjusted the build-path remapping and checked the rebuilt output more carefully. It was a reminder that privacy review has to include the artifacts people actually download, not only the source files.

The project also enabled GitHub source and dependency scanning, and prepared a workflow to produce build provenance attestations. The plan is to verify the exact installer that will be distributed, rather than rebuild or modify it after attestation. An attestation helps establish where an artifact came from; it is not a guarantee that the software is free of malware or defects.

We have been testing behavior from the user's side, too: browser journeys, Rust behavior-driven scenarios, update verification, and listening-history continuity. A couple of browser test failures turned out to be stale expectations rather than broken BPM behavior. Separately, the automatic BPM detector can still choose half or double the tempo a listener expects; that is being tracked in [issue #36](https://github.com/angleton/ErAudio/issues/36).

## What comes next

The beta is a starting point, not the finish line. Remaining work includes isolated desktop audio capture, safe update installation and restoration, cross-device history verification, and more testing of the actual installer and installed app. The YouTube visibility changes also need continued testing and policy review.

The plan is to publish the [first ErAudio Desktop beta](https://github.com/angleton/ErAudio/releases/tag/desktop-beta-1) on GitHub, with a [Windows x64 installer](https://github.com/angleton/ErAudio/releases/download/desktop-beta-1/ErAudio-Desktop-beta-1-x64-setup.exe) available directly from the release. It will be both my first solo beta and my first GitHub release, which makes this milestone especially exciting. In the meantime, the [browser player](https://ericangleton.com/eraudio/) remains available without an installation or account.
