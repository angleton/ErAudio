---
title: "Classic Winamp Skins Come to ErAudio"
date: 2026-12-24
description: Bring a user-supplied classic Winamp skin to ErAudio, with local storage and the original player's compact dimensions.
---

ErAudio's interface was inspired by the classic Winamp player and its Pitchfork plugin. Now there is another way to bring some of that history into the experience: you can apply a classic Winamp skin to ErAudio itself.

The [Winamp Skin Museum](https://skins.webamp.org/) is a great place to explore the skins people created. Find one you like, download its `.wsz` file to your computer, and then choose it in ErAudio:

1. Open the [ErAudio web player](/eraudio/) and select **LOAD SKIN**.
2. Choose the downloaded `.wsz` file. Classic skin archives saved as `.zip` work too.
3. To try another skin, use **MENU → LOAD SKIN**. To return to ErAudio's default appearance, choose **MENU → REMOVE SKIN**.

ErAudio does not bundle or host skins. The file you choose is read locally, and a copy is saved in this browser so it can be restored on a later visit. It is not uploaded or synchronized between devices. The original download stays on your computer when you remove the skin; keep that file if you want to use it on another device or after clearing browser data.

## Appearance or flexibility

One of the things I like about ErAudio's default appearance is that its main player is resizable. A classic skin, however, was drawn for a particular player layout. Stretching that artwork to fit a different shape can make it look less like the skin someone chose in the first place.

When a skin is active, ErAudio fixes the main player at the classic **275 × 116** dimensions rather than letting it be resized. The other panes keep their existing sizing behavior. Remove the skin and the default main player returns to its previous size and resizability.

That trade-off is intentional: if someone goes to the trouble of finding and applying a classic skin, I want its appearance to take priority. It is also reversible whenever flexibility matters more.

## Making the skin fit ErAudio

ErAudio uses supported artwork for the main player, transport buttons, and playlist panes. Its own controls, including the DJ and history panes, can also adopt colors from the skin. **PL** opens ErAudio's chapters and timestamps, while **ML** opens its YouTube videos pane; ErAudio adds those labels so they remain consistent across skins. Additional controls remain available through **MENU**.

This is an initial implementation, not a complete recreation of Winamp. Some artwork is decorative, missing pieces use fallback styles, and modern `.wal` skins and equalizer artwork are not supported. The [skin guide](https://github.com/angleton/ErAudio/blob/main/skin/README.md) has more details about supported assets and local storage.

I am looking forward to trying different community skins and seeing how they feel alongside ErAudio's own features. It is a small way to connect the player more directly to the software that inspired it, while still keeping the browser-based experience.
