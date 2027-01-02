---
title: "ErAudio: Sharing the Moment and Making Room to Listen"
date: 2027-01-01
description: A day's work on precise cue-point sharing, autoplay, resizable playlists, and a closer look at the YouTube player.
---

ErAudio draws on Winamp and its Pitchfork plugin, but it is also built around how I listen now: an audio-first player with fine-grained speed controls, saved locations, and an objective record of what I actually listened to.

Today was one of those days when several small requests turned into a surprisingly connected set of changes. Much of the work centered on a simple question: **how do I share a particular moment in a long mix without losing the context around it?**

The answer involved more than copying a timestamp. We also changed what happens when someone opens a link, made the playlist easier to resize, revisited the minimum YouTube player size, and cleaned up a few desktop details.

## Sharing a moment, not just a video

Long DJ sets are one reason I care about ErAudio's saved locations. If a transition or track begins an hour into a mix, I want to be able to return to that point and share it without asking someone else to scrub through the video.

The **M+** control already lets me save a location. Now I can right-click a saved marker on the position bar, an entry in **LOCATIONS**, or a saved location in the playlist, and choose **COPY ERAUDIO LINK**. The copied link preserves the saved timestamp, including fractional seconds. The player also accepts clock-style timestamps such as `50:19`.

There is an important distinction between preserving a timestamp and promising a perfectly precise seek. ErAudio passes the requested position to YouTube, but YouTube may seek approximately. Keeping the full timestamp in the link still matters: I do not want the link itself to discard precision before the player even receives it.

The existing ErAudio share links use a separate endpoint to supply a video's title and thumbnail to social platforms before opening the player. That does not guarantee how Facebook or another site will render a preview, but it gives those services video-specific information rather than only the generic player page.

We also brought back **COPY YOUTUBE LINK** alongside **COPY ERAUDIO LINK**. Sometimes I want to share the ErAudio experience; other times, a direct YouTube link is more useful. YouTube links use whole seconds, with fractional positions rounded down. Both options are available from the relevant video, playlist, history, and saved-location menus; local audio files are not shareable this way.

Finally, **OPEN AUDIO** now accepts ErAudio links as well as YouTube URLs and video IDs. A link created by ErAudio should not be rejected by ErAudio's own open dialog, and its starting position and autoplay choice should carry through.

## Choosing whether a cue should play

Opening a link and selecting a saved cue raise another question: should playback start immediately, or should the player wait?

There is now an autoplay preference on the Play control. Right-click Play, or focus it and press **Shift+F10**, to switch the setting. When enabled, a green trace follows the play arrow or pause bars. The existing yellow playback border remains a separate indicator.

The preference applies to selecting saved locations and to the local default for opening shared links. With autoplay on, selecting a location attempts to play from it. With autoplay off, the player cues the location and displays its position, leaving me to press Play or Space. A copied ErAudio link includes the sender's autoplay choice; an explicit choice in a link takes precedence when the recipient opens it.

That preference is not a way around browser autoplay restrictions or YouTube's player-visibility requirements. A browser may still block audible playback, in which case the listener has to start it. The goal is to make ErAudio's own intent clear, not to promise that every browser will permit it.

## Making space for the playlist

ErAudio's panels are part of the Winamp inspiration, but their sizes also need to work for the listener. The **ErAudio Playlist** now has a bottom resize handle: drag it up to make the panel shorter or down to show more entries. The handle supports keyboard resizing, and the chosen height is saved locally.

That sounds small, but a compact playlist matters when the main player, history, and video are all competing for space. The change also had to work with classic skins without taking away the default interface's resizability.

## A video-size mistake worth correcting

The floating YouTube player led to a useful correction. Its original compact viewport was **200 × 200**. Widescreen video displayed black bars in that square, so an earlier change made the player 16:9 while keeping the width at 200 pixels. That removed the bars—but also reduced the viewport height to 112.5 pixels.

On reviewing [YouTube's embedded-player requirements](https://developers.google.com/youtube/terms/required-minimum-functionality), we found that the viewport must be at least **200 × 200**. We had preserved the width while inadvertently dropping below the required height. I verified the actual iframe dimensions and corrected the minimum rather than treating the earlier decision as settled.

The compact widescreen player is now **356 × 200.25**. In a narrow window, it can use a **200 × 200** viewport instead, where YouTube may letterbox the video. The regular floating size still starts at up to **480 × 270** when space permits, and the player remains resizable.

This fixes a specific size problem, not every possible YouTube compliance question. Visibility, controls, data handling, and other policies still deserve their own review.

## Small desktop details

Several other changes made the desktop experience less distracting:

- Revealing the video no longer scrolls the desktop title area out of view.
- The update-ready label became a compact green circular arrow, with its explanation available through an accessible tooltip.
- A chapter-lookup error is now associated with the current video, so an old or late-arriving error does not linger as if it belongs to the next track.
- The title-bar documentation link now uses the ErAudio logo instead of a question mark. After trying it on the right, I preferred the logo immediately before the ErAudio name. It still opens the same documentation.

That last visual tweak also exposed an intermittent timing problem when a saved classic skin restored before the desktop title bar was initialized. We corrected that path and added a test that deliberately exercises the ordering.

## Ideas for the next session

Not everything discussed today was implemented. Two ideas are now tracked separately.

First, I would like ErAudio to estimate a song's **musical key** and make that information easy to consult while mixing. A compact display such as `~Am` could sit between the timer and scrolling title, with a tooltip explaining that it means an estimated A minor. Long mixes can change key, so a single label for an entire video would not always be enough.

The idea in [issue #48](https://github.com/angleton/ErAudio/issues/48) is to explore analysis as people listen, retaining the **original-speed key** rather than saving a pitch-shifted result when playback speed changes. Key estimates could eventually be compared with listening history to show which keys appear most often in what I listen to. Unanalyzed portions would have to remain unknown, and any estimates would need clear uncertainty and sensible storage limits. YouTube policy and audio-access questions also need review before assuming a particular implementation is allowed.

The second idea came from videos that are mostly a still image, sometimes with a small animated visualizer. Could ErAudio identify those and choose a smaller floating video by default? We deferred that work to [issue #49](https://github.com/angleton/ErAudio/issues/49). Sampling frames could produce an estimate, but it cannot prove that the rest of a video never changes. It would also require careful attention to capture permissions, privacy, and YouTube's policies. No automatic video-frame capture was added today.

## A good amount of ground

Looking back, the through-line was not just a longer feature list. It was making the player more useful for the actual listening journey: save the moment, share it in the form that makes sense, choose whether it starts playing, and arrange the interface around what I am doing.

The changes are shared by the browser player and, where applicable, the Windows desktop app. The web player remains the easiest way to try ErAudio: [open it in a browser](/eraudio/) without installing an app or extension. The desktop builds and their update pipeline continue to be tested separately, because a passing browser test is not the same thing as verifying every installed-app scenario.
