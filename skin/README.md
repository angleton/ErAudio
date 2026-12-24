# Classic Winamp skins

[Back to ErAudio](../README.md)

ErAudio can use a classic Winamp skin that you supply. No skins are included with ErAudio.

## Apply or remove a skin

1. Download a classic `.wsz` or `.zip` skin to your computer.
2. In ErAudio's default player, select **LOAD SKIN** and choose the downloaded file.
3. While a skin is active, select **MENU** to reach ErAudio's extra controls. Use **MENU → LOAD SKIN** to choose a different skin or **MENU → REMOVE SKIN** to return to the default appearance.

Removing a skin also deletes ErAudio's locally saved copy, but does not delete the original file you downloaded. If a replacement skin cannot be loaded or saved, the existing skin is kept.

## Appearance and controls

The skinned main player is fixed at the classic **275 × 116** size. The visualizer fits inside it; playback, seeking and volume remain available. **MENU** contains ErAudio-specific controls such as video, playlists, history, BPM, audio sharing and account settings. The menu is positioned away from the YouTube player; if there is not enough room, move or minimize the video or enlarge the window.

ErAudio uses supported main-player artwork, title-bar and transport-button sprites, and playlist colors. This is not a complete Winamp interface: some controls depicted in the artwork are decorative, and controls without matching artwork keep ErAudio's appearance. Missing artwork falls back to the default. Modern `.wal` skins and equalizer artwork are not supported.

Removing the skin restores the default player's resizability and its previous saved size.

## Storage and limits

The selected archive is stored locally in the browser's IndexedDB and restored on later visits. It is not uploaded or synchronized with a Google account. Browser profiles, website origins and the desktop app have separate local storage; clearing site data can remove the saved skin. Keep your original file if you want to use it elsewhere or restore it later.

Archives may be up to **16 MiB**, with at most **8 MiB** of supported extracted artwork and 256 archive entries. Unsupported or malformed archives produce an error without replacing the current skin.

## Implementation

The player reads the selected archive locally without extracting files to disk. Classic bitmap assets are matched case-insensitively; only supported assets are used. ZIP decompression uses the bundled [fflate](https://github.com/101arrowz/fflate) library under its [MIT license](./vendor/LICENSE.fflate).
