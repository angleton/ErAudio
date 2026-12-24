---
title: "ErAudio's Winamp Roots: Pitchfork and the DJ Pane"
date: 2026-12-08
description: How Winamp and its Pitchfork plugin motivated ErAudio, and how the project's GitHub issues chart where it goes next.
---

ErAudio did not start from a blank page. It started from a memory of Winamp — the compact 2.x player with its stacked windows, its spectrum bars, and an ecosystem of plugins that let you reshape playback however you wanted. ErAudio's interface is modeled on that classic Winamp 2.x layout, from the main player down to the optional panes you can summon and dismiss.

The plugin that influenced ErAudio the most was [Pitchfork for Winamp](https://jevon.org/wiki/Pitchfork_for_Winamp), Jevon Wright's shareware plugin from 2007 that let you modify the speed and tempo of the current song while it played. It turned Winamp from a player into something closer to an instrument: nudge a track faster, drag it slower, and hear the result immediately. That idea — precise, continuous control over playback speed as a first-class feature rather than a buried setting — is the direct ancestor of ErAudio's DJ pane, which brings Pitchfork-style high-granularity speed control to YouTube playback in the browser.

The homage is right in the project's name: the repository describes itself as the ErAudio YouTube Web Player *with Pitchfork High-Granularity Control*. Where the original plugin worked on local MP3s inside Winamp, ErAudio applies the same philosophy to a streaming source, pairing the speed control with automatic BPM detection and a live beat light so you can see what a tempo change does, not just hear it.

The Winamp influence is also a roadmap, and it is tracked in the open on the project's [GitHub issues](https://github.com/angleton/ErAudio/issues). A few of them show where this is heading:

- [Classic Winamp skin (.wsz) support](https://github.com/angleton/ErAudio/issues/5) now lets ErAudio load user-supplied community skins, bringing the visual side of the tribute to life. The issue also tracks further improvements.
- [Porting BPM detection to a Rust crate compiled to WebAssembly](https://github.com/angleton/ErAudio/issues/30) would make the tempo analysis behind the DJ pane faster and reusable outside the browser.
- [A multichannel DJ mixer with independent ErAudio players](https://github.com/angleton/ErAudio/issues/24) and [automated audio mixing and transitions](https://github.com/angleton/ErAudio/issues/17) push the Pitchfork idea to its logical end: not just controlling one track's tempo, but blending several.
- [Local audio file playback](https://github.com/angleton/ErAudio/issues/4) would close the loop with Winamp itself, bringing the player back to the local files where this all began.

If one of these stands out to you, use the **▲** button beside its link to vote for it — no account needed, and selecting it again removes your vote. Votes are weighted: anonymous votes count once, and signing in below the list with Google, GitHub, or YouTube makes your vote count more — all three together count ten times. The counts are live, shared across readers, and help decide what gets built next. Account use in voting is covered by the [privacy policy](/privacy.html).

Working through issues like these is how ErAudio improves over time: each one is small enough to ship on its own, and together they move the player closer to the thing that motivated it — Winamp's mix of playfulness and control, rebuilt for the way I listen now.

<script src="/assets/issue-votes.js" defer></script>
