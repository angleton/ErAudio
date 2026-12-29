# Audio visualizer

The player and the standalone preview use the same spectrum renderer. The browser player supplies real frequency levels from shared tab audio; desktop starts isolated player audio capture automatically. The preview supplies simulated levels. The renderer draws them on a canvas and does not capture or record audio.

## Try it

Open [preview.html](./preview.html) directly in a browser. It works offline and needs no YouTube playback, sign-in, or audio sharing. Move **Frequency bands** to try 8–512 bands. Below 512 bands, gaps gradually appear and the fill quickly develops flat tops; white peak dots gradually become rectangular lights. At 16 bands and below, the display is a grid of whole LED-like blocks. Turn off **Dynamic colors** for a solid green display. Hold Shift and drag with the left mouse button to draw a reactive spectrum along a freehand line. Use **Pause** to hold the fill while the white peak markers fall; **Resume** restarts the simulation. The preview does not change the player's saved settings.

Edit a file, save it, and reload the preview to see the change. Edits to the shared renderer affect both the preview and the player.

For an unrelated mixer navigation concept, open [carousel-preview.html](./carousel-preview.html) directly in a browser. It starts with six mock players around a mixer placeholder; add players or remove the selected player to try anywhere from zero to twelve. Removing a player marked as playing and audible in the simulated mix asks for confirmation; removing other players does not. Click a player's title name to edit it; press Enter or move focus away to save, or Escape to cancel. Its number cannot be edited. Names are temporary and reset on reload. One sample player is marked as audible in a simulated mix. Click the mixer to bring it forward; click it again, press Escape, or select a player to return it to the center. Select players by clicking them, using the numbered or previous/next buttons, pressing left/right arrows while the carousel is focused, or scrolling over the carousel with the mouse wheel. Scroll outside the carousel to move the page. It plays no audio and does not change ErAudio. Its appearance is in the HTML file and its sample players and navigation are in [carousel-preview.js](./carousel-preview.js).

## Files and responsibilities

| File | Purpose |
| --- | --- |
| [spectrum.js](./spectrum.js) | Shared frequency-to-band mapping, peak timing, and canvas drawing. Start here to change the visualization. |
| [drawn-spectrum.js](./drawn-spectrum.js) | Shift-drag handling and audio-reactive freehand spectra, shared by the player and preview. |
| [preview.html](./preview.html) | Standalone preview page and controls. |
| [preview.js](./preview.js) | Simulated frequency levels and preview controls. It does not affect the player's audio or BPM detection. |
| [carousel-preview.html](./carousel-preview.html), [carousel-preview.js](./carousel-preview.js) | Offline mockup of carousel navigation between up to twelve future mixer players. |
| [../styles.css](../styles.css) | Shared `.vis-container` background and `#live-spectrum` canvas size and glow. Changes to these rules affect both displays. |
| [../app.js](../app.js) | Manages tab audio capture, the audio analyzers, player pause state, and the renderer's animation loop. BPM detection is separate in [../bpm/](../bpm/README.md). |

## Change the display

In [spectrum.js](./spectrum.js):

- **Fill colors:** In `draw()`, change the `hue` calculation or the `hsl(...)` color passed to `colors.addColorStop()`. The dynamic calculation goes from green for quiet levels toward red for loud levels; `ledGreen` sets the solid-green option.
- **Peak markers:** Change `peakColor` near the top of the file. `dotRadius` sets the dense-mode dots; the `roundRect()` drawing blends them into full LED blocks as `ledStrength` increases.
- **Filled shape:** The `drawing.lineTo()` calls trace the top and bottom of the filled spectrum. Change those calls to draw a different outline.
- **LED-like blocks:** Change `ledTransitionBands`, `ledMaxGap`, or `ledMaxHeight` to adjust when gaps appear and how large blocks become. `ledShapeRate` controls how quickly slanted tops flatten, and `ledShapeCompletion` sets how far through the transition tops become completely flat. Gaps and whole-block levels continue to develop gradually toward `ledMinimumBands`.
- **Peak timing:** Increase `peakHoldMs` to keep dots at their peaks longer; increase `peakFallPerMs` to make them fall faster. For example, changing `peakHoldMs` from `200` to `400` doubles the hold time.
- **Height and frequency response:** `quietDb` and `loudDb` set the decibel range mapped to heights from zero to full. `lowHz` and `highHzLimit` set the displayed frequency range. Band edges are logarithmic, spreading bass and treble across the canvas.

The simulation in [preview.js](./preview.js) can also be edited to try different patterns; it is not the player's audio analyzer.

In [drawn-spectrum.js](./drawn-spectrum.js), `lifetimeMs` controls how long a completed line stays visible, `fadeMs` controls its fade-out at the end of that lifetime, `heightFraction` controls the height of its levels on each side relative to the canvas, and `pointSpacing`, `maxPoints`, `maxBands`, and `maxStrokes` bound drawing detail and work. Change the baseline's `strokeStyle`, the per-level `hsl(...)` color, or `ledGreen` to customize their appearance. Bass maps to the beginning of the line and treble to the end. Levels extend equally on both sides, perpendicular to the drawn line. Coordinates are normalized so lines follow canvas resizing. Each line uses the shared renderer's current band levels; paused audio holds those levels, and stopping sharing clears the drawings.

## How the renderer is called

`new ErAudioSpectrum(canvas, drawing, sampleRate, fftSize, now, options)` creates a renderer for a canvas and its 2D context. `sampleRate` and `fftSize` describe the frequency data, and `now` is the starting time in milliseconds. The optional `options` object accepts `idleStartup: true` to show the one-time startup sweep; it defaults to false.

On each animation frame, the caller invokes `draw(bins, bandCount, now, paused, ratio, showPeaks, dynamicColors)`:

- `bins` is a `Float32Array` of frequency magnitudes in decibels, as returned by `AnalyserNode.getFloatFrequencyData()`; silence can be `-Infinity`.
- `bandCount` is the number of displayed bands. Changing it resets the held peaks.
- `now` is the animation timestamp in milliseconds, and `ratio` is the device pixel ratio.
- When `paused` is true, the caller must keep `bins` unchanged. The fill then stays fixed while existing peak dots fall instead of being refreshed.
- `showPeaks` is optional and defaults to true. When false, peak markers are hidden while their timing continues; the player exposes this as **DECAYING PEAKS** in the right-click settings.
- `dynamicColors` is optional and defaults to true. When false, the fill is solid green; peak markers remain white. Pass the same setting as the final argument to the freehand renderer's `draw()` to keep its colors consistent.
- After `draw()`, `bandLevels` contains the normalized live levels used by the freehand spectra.

Call `cancelIdleStartup()` when playback starts to immediately clear an active sweep and its synthetic peaks, even before audio arrives. It has no effect after the sweep has ended or been canceled.

The player handles capture and calls the renderer; the preview creates its own synthetic bins. Neither the renderer nor the preview needs a Google account.

When audio sharing starts while playback is idle, the player opts into a one-time startup sweep. With listening history, its frequency balance is inferred locally from listening-weighted YouTube titles: recognizable dance/electronic titles emphasize bass and treble, while other recognized styles use their own broad frequency balance. The sweep randomizes its peaks for each start. If history has no listened spans, the original full-height sweep remains; if spans exist but no titles can be classified, the sweep uses a neutral randomized profile. No history is uploaded or genre lookup requested for this effect. The fill falls at `peakFallPerMs`, the same rate as the existing peak markers, to show that capture started even in silence. Playback or detected audio immediately cancels the sweep and its synthetic peaks; actual audio levels remain separate from this visual effect and continue to drive BPM detection and freehand spectra. Starting sharing during playback skips the sweep. The standalone preview does not opt in.

In the player, the visualizer's **−** button hides the spectrum, leaving the timer-and-title strip; **+** shows it again and restores the previous player height. The layout is controlled by `.visualizer-minimized` in [../styles.css](../styles.css), and the toggle is wired in [../app.js](../app.js). Drawing pauses while hidden, but audio capture and BPM detection continue.

## Tests

From the repository root, with Node.js 24+ and the existing Playwright Chromium setup:

```powershell
node --test tests\spectrum.test.cjs tests\spectrum-preview.test.mjs
node --test --test-name-pattern "live spectrum" tests\top-browser.test.mjs
```

The first command checks peak behavior, band changes, and the offline preview. The second checks that the player uses the renderer and stops sampling on pause. If Playwright or Chromium is missing, see the setup commands in the [development guide](../docs/development.md#automate-worker-deployments-with-github-actions).
