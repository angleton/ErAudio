# BPM detection

This folder contains ErAudio's live tempo and beat detection. [tempo.js](./tempo.js) estimates the tempo (BPM) and beat timing of the shared tab audio, combines that with tapped tempos, and tells the player when the beat light should flash. It runs entirely in the browser, keeps no history, and uploads nothing.

The detector does not capture audio, draw anything, or touch the page. [../app.js](../app.js) handles those parts: it captures tab audio, feeds band levels to the detector on every animation frame, displays the BPM, and animates the beat light. The two are kept separate so the algorithm can be read, tested, and tuned without the rest of the player.

## Files and responsibilities

| File | Purpose |
| --- | --- |
| [tempo.js](./tempo.js) | The `LiveTempo` class and all detection math: band levels, onset detection, tempo and beat-phase estimation, bar and phrase accents, tap tempo, and the beat-light timing fallback. It loads as the browser global `ErAudioLiveTempo` and as a CommonJS module in Node. |
| [../tests/tempo.test.cjs](../tests/tempo.test.cjs) | Node unit tests that drive the detector with synthetic beats. No browser is needed. |
| [../app.js](../app.js) | Wiring only: it creates the audio analyzer, calls `update()` and `beatAt()`, records taps, and decides when to reset. Search for `liveTempo` and `ErAudioLiveTempo`. |

## Overview of the pipeline

```text
tab audio ─► 4096-point FFT ─► 3 band levels per frame ─► resampled to 20 ms
         ─► spectral flux (onset strength) ─► 10 s onset history
         ─► autocorrelation ─► tempo (BPM)       ─┐
         ─► circular mean    ─► beat phase        ├─► beatAt(now) ─► beat light
         ─► 50 s history     ─► bar/phrase accents┘
taps ────────────────────────► tap BPM, tempo hint, beat hint ─┘
```

Each stage is described below in the order it runs.

## 1. Input: three frequency bands

The player connects the shared tab audio to a dedicated `AnalyserNode` with `fftSize = LiveTempo.analyzerFftSize` (4096) and no smoothing. That's separate from the visualizer's 32768-point analyzer: a short FFT window keeps drum attacks sharp in time, while the visualizer wants fine frequency detail.

On each animation frame, the player reads the analyzer's decibel bins and reduces them to three band levels with `LiveTempo.bandLevel(bins, start, end)`. `LiveTempo.bandBins(sampleRate, binCount)` converts the band edges to bin indexes:

| Band | Range | Weight | Typical content |
| --- | --- | --- | --- |
| Bass | 35–180 Hz | 0.65 | Kick drum, bass line |
| Low-mid | 180–600 Hz | 0.25 | Snare body, toms, low chords |
| Upper-mid | 600–3500 Hz | 0.10 | Snare crack, claps, percussive attacks |

`bandLevel()` converts each bin from decibels to power, sums the power across the band, and log-compresses it: `log10(1 + power × 1e8) / 6.5`. The sum keeps a loud kick from being diluted by quiet neighboring bins; the logarithm keeps changes in loud passages proportional to changes in quiet ones, so a heavily compressed master doesn't flatten the onsets.

The player only calls `update()` while the video is playing, the tab is visible, no scrub or nudge preview is in progress, and at least one Pitchfork AUTO counter is on.

## 2. Resampling to a fixed 20 ms grid

Animation frames don't arrive at a steady rate, so `update(now, bands)` resamples the band levels onto a fixed grid with one sample every 20 ms (50 per second). Each grid sample is linearly interpolated between the previous frame and the current one.

Gaps in the frame timing are handled explicitly rather than smoothed over:

- **Gaps over 120 ms** (`maxInterpolationMs`) record missing samples (`null`) instead of interpolating, so a stalled tab doesn't invent a fake onset or a fake silence. Later stages skip `null` samples.
- **Gaps over 500 ms** (`maxGapMs`), or time going backwards, reset the detector. The remembered beat for the light is kept (see section 8).

## 3. Onset strength (spectral flux)

For each grid sample, the detector computes a weighted, half-wave rectified spectral flux: for each band, the amount the level rose since the previous sample, ignoring drops, multiplied by the band weight and summed. A small floor (`onsetFloor`, 0.001) is subtracted so steady sound and noise register as zero.

The result is an *onset strength* signal that spikes when something percussive starts. Bass is weighted most heavily because, in most dance and pop music, the kick drum carries the beat most reliably.

Two histories are kept:

- `onsets`: the last 500 samples (10 seconds), used for tempo and phase.
- `structureOnsets`: the last 2500 samples (50 seconds), used for bar and phrase accents.

## 4. Tempo by autocorrelation

Once there are at least 6 seconds of history (300 samples) and an onset in the last 2 seconds, the detector estimates the tempo at most once per second, in `estimateTempo()`:

1. **Prepare the signal.** The onset history is mean-centered and smoothed with a small `[1, 2, 1] / 4` filter, which tolerates beats landing a sample early or late.
2. **Autocorrelate.** For every lag between 15 samples (300 ms, 200 BPM) and 55 samples (1100 ms, about 55 BPM), the detector computes the normalized correlation between the signal and a copy of itself shifted by that lag. A repeating beat produces high scores at its period and at multiples of it. A lag is only scored if at least 75% of its sample pairs are present (not `null`).
3. **Find peaks.** Local maxima of the score curve are candidate periods.
4. **Avoid half tempo.** Strong beats repeat at their own period, but also at every multiple of it, so the strongest peak is often two beats long. The detector picks the *shortest* peak scoring at least 0.38 and at least 88% of the best peak. Then, if a peak at about half that lag scores at least 0.34 and at least 45% of the chosen peak, it uses the shorter lag instead. This catches quieter off-beats between strong accents (for example, kick on 1 and 3, snare on 2 and 4).
5. **Apply a tap hint, if any** to favor a nearby audio peak (see section 7).
6. **Refine.** A parabola is fitted through the chosen peak and its two neighbors for sub-sample precision. Without this, 20 ms resolution would only allow coarse steps such as 120 and 125 BPM.
7. **Convert.** `BPM = 60000 / (lag × 20 ms)`, rounded and limited to 55–200 BPM. The displayed tempo can then be blended with the tapped tempo (section 7).

If no peak qualifies, the estimate is `null`, and the previous estimate stays visible until it expires (see section 9).

## 5. Beat phase by circular mean

Knowing the tempo says how far apart beats are, not *when* they land. `estimateBeatPhase()` finds the timing:

1. Every onset sample's time is converted to an angle on a circle whose circumference is one beat period.
2. The detector takes the onset-strength-weighted mean of those angles (a circular mean using cosine and sine sums).
3. The length of the mean vector, divided by the total weight, measures how consistently onsets line up with that period, from 0 (scattered) to 1 (perfectly aligned). Below 0.45 (`phaseConfidence`), the phase is rejected.
4. The mean angle becomes a timestamp, `phase`, of a beat. Every beat is then `phase + n × period`.

A confident phase is stored as `audioBeat` with the time it was confirmed. When a new tempo estimate matches the stored beat (within 8%) but its phase isn't confident, the stored beat is still marked as confirmed, so brief busy passages don't break the timing.

## 6. Bar and phrase accents (experimental)

With a confirmed beat, `estimateStructure()` looks for longer patterns in the 50-second history:

1. Onset energy within ±25% of a period around each predicted beat is added up per beat. Only beats with a complete, at least 75%-observed window count.
2. **Bars:** beats are grouped by position in a 4-beat cycle, and the average energy of each position is computed (each needs at least 2 observed beats). If the strongest position beats the runner-up by at least 15% (`structureContrast`), it's treated as the first beat of the bar (the downbeat).
3. **Phrases:** among the downbeats, the same comparison over a 16-beat (four-bar) cycle picks the start of a phrase.

In `beatAt()`, the beat just *before* a downbeat is labeled `bar`, and the beat just before a phrase start is labeled `phrase`. The player colors those flashes orange and red so a DJ can see a bar or phrase ending coming. Accents are only shown when the beat timing is confirmed, and structure is cleared when the tempo is lost.

## 7. Tapping

Tapping the main BPM readout or either DJ BPM button uses three static helpers:

- `LiveTempo.addTap(taps, now)` adds a tap time. A gap of more than 2.5 seconds since the previous tap starts a new measurement, and at most the last 8 taps are kept.
- `LiveTempo.tapBpm(taps)` averages the tap intervals into a BPM once there are at least 2 taps. The player displays it on the main readout for 3 seconds after the last tap.
- `LiveTempo.steadyTapBpm(taps)` returns a tempo only if the last 4 taps are evenly spaced, each interval within 12% of their average.

While playing, every tapped tempo is passed to `rememberBeat()`, so the beat light can start from just two taps (section 8). After four steady taps, the player averages up to the last eight taps in that steady sequence and tracks how long the sequence has lasted. Each new steady tap refreshes two hints:

- `setTempoHint(bpm, duration, lastTap)`: the tap weight rises linearly with the duration of steady tapping, reaching 100% after 10 seconds. That weight holds for 30 seconds after the last tap, then fades to zero over the next 30 seconds. It also favors autocorrelation peaks within 8% of the tapped tempo. The displayed BPM is a weighted average of that audio estimate and the tapped BPM, so it can reflect the listener's beat even when audio disagrees. If no audio estimate is available while analysis is running, the display uses the tapped BPM and identifies it as unconfirmed, until the hint expires. Without audio analysis, the main readout still shows a manual tap for 3 seconds.
- `setBeatTapHint(bpm, lastTap)`: for 60 seconds, the beat light follows the tapped timing. While the main readout shows a fresh tap it uses the tapped tempo; afterward it follows the blended BPM, re-anchoring to the nearest beat when the tempo changes. When an audio estimate agrees with the tapped tempo, `estimateBeatPhase()` runs again with onsets near the tapped beats weighted up to four times more heavily. If that finds a phase within ±25% of a period of the tap timing, the tap timing is nudged toward it by 15% of the difference, at most 15 ms per second. This gradually lines the taps up with the music without jumping. Conflicting or unavailable audio leaves the timing marked uncertain.

An uneven sequence must become steady again to build a new weight; a gap of more than 2.5 seconds starts a new sequence. The tempo calculation still uses at most eight recent taps even when the sequence lasts longer.

## 8. Beat light timing: `beatAt()`

The player calls `beatAt(now, { continueWhenUncertain: true })` on every animation frame while the light is on and the video is playing. It chooses a beat source in this order:

1. **Active tap hint** (from steady taps, within 60 seconds).
2. **Confirmed audio beat**, if its tempo is within 8% of the current estimate and it was confirmed in the last 3 seconds.
3. **Remembered beat** (`lastBeat`): the most recent beat from either source, or a tempo-only fallback. If the detector knows a tempo but has no reliable phase, the remembered beat starts at the current time.

The result is `{ lit, confidence, boundary? }`:

- `lit` is true within ±50 ms of a predicted beat, so each flash lasts 100 ms (`beatFlashMs`).
- `confidence` is `estimated` when audio has recently confirmed the timing, and `uncertain` otherwise. The player shows **?** for uncertain timing, which can drift.
- `boundary` is `bar` or `phrase` on confirmed beats before a structural boundary (section 6).

### Why the light keeps going

The light should keep flashing whenever it's on and music is playing. Detection, however, regularly restarts: when there's less than 6 seconds of history, after pauses, seeks, tab switches, and speed changes. To bridge those restarts:

- `reset({ preserveBeat: true })` clears detection and tap hints but keeps `lastBeat`. The player uses this for pauses, seeks, scrubbing, buffering, tab switches, and frame gaps. The light is dark while paused and resumes immediately at the remembered tempo, marked uncertain until audio confirms it again.
- `scaleBeat(factor, now)` rescales the remembered tempo and active tap hints when playback speed changes. The YouTube player reports the new rate, and the player passes `newRate / oldRate`. The beat is anchored at the nearest predicted beat so the light continues smoothly. A subsequent `reset({ preserveBeat: true, preserveTapHint: true })` restarts audio analysis without extending the hint's expiration. For example, 120 BPM becomes 180 BPM at 1.5×. Speed changes are frequent in DJ use, so they must not silence the light.
- `reset()` without `preserveBeat` forgets everything. The player uses this only when the track changes or playback fails, because a new song has a new tempo.

With no detected or tapped tempo yet, there is no default: the light waits rather than flashing at a guessed tempo.

## 9. When an estimate expires

At the end of each `update()`, the audio estimate is cleared if there has been no onset for 2 seconds or no confident estimate for 3 seconds (`confidenceHoldMs`). That keeps the last estimate visible through short breakdowns while stopping it from claiming audio confirmation during silence or ambient sections. An active tap hint can still supply an explicitly unconfirmed BPM. The bar and phrase history is cleared at the same time. The remembered beat for the light is not cleared.

## Tuning

All tuning constants are at the top of [tempo.js](./tempo.js):

| Constant | Default | Effect of changing it |
| --- | --- | --- |
| `sampleMs` | 20 | Grid resolution. Smaller is more precise but costs more work and makes lags span more samples. |
| `weights` | 0.65, 0.25, 0.1 | Band influence on onsets. Raise the upper-mid weight for music driven by snares or hi-hats rather than kicks. |
| `bandEdgesHz` | 35, 180, 600, 3500 | Band boundaries in hertz. Changing the count of bands requires matching `weights`. |
| `analyzerFftSize` | 4096 | Analyzer window. Larger blurs onsets in time; smaller blurs bass frequencies. |
| `onsetFloor` | 0.001 | Minimum flux treated as an onset. Raise it if noise produces false tempos. |
| `phaseConfidence` | 0.45 | Required beat alignment for a phase. Lower accepts looser grooves but risks wrong timing. |
| `confidenceHoldMs` | 3000 | How long an estimate or confirmed beat stays valid without reconfirmation. |
| `maxInterpolationMs`, `maxGapMs` | 120, 500 | Frame gaps that are treated as missing data, and gaps that restart detection. |
| `tempoHintMs`, `tempoHintFadeMs` | 60000, 30000 | Tap hint lifetime and the duration of its fade. |
| `tapFullWeightMs` | 10000 | Duration of steady tapping needed for full tap weight. |
| `phaseWindowFraction` | 0.25 | Portion of a period treated as "near" a beat for hints and structure. |
| `phaseCorrection`, `maxPhaseCorrectionMs` | 0.15, 15 | How quickly audio corrects tapped timing. |
| `beatFlashMs` | 100 | Length of each beat-light flash. |
| `beatBpmTolerance` | 0.08 | How closely two tempos must agree to be considered the same. |
| `structureSamples`, `structureContrast` | 2500, 1.15 | History length for bar and phrase accents, and how much stronger the accented beat must be. |
| `tapMaxGapMs`, `tapMaxCount` | 2500, 8 | Tap measurement window. |
| `steadyTapCount`, `steadyTapTolerance` | 4, 0.12 | Number and evenness of taps needed for a hint. |

The audio detection and new tap-hint range (55–200 BPM) is set by `minLag`, `maxLag`, the final clamp in `estimateTempo()`, and the hint setters. A retained hint can scale outside that range when playback speed changes.

The half-tempo thresholds (0.38, 0.88, 0.34, 0.45) and the tap-hint thresholds (0.25, 0.35, 0.65) are inline in `estimateTempo()`. Change them one at a time and recheck the tests and some real tracks.

## Known limitations

- Syncopated, swung, or very sparse rhythms can register at half or double tempo.
- Songs with tempo changes take a few seconds to settle on the new tempo.
- Accents assume four beats per bar and four bars per phrase. Other meters show no accents or misplaced ones.
- During the uncertain fallback, the light runs on a clock rather than the audio, so it can drift away from the beat.
- Accuracy depends on the shared tab audio; heavily filtered or very quiet audio gives weaker onsets.

## Using the detector

```js
const detector = new ErAudioLiveTempo(); // or require('./bpm/tempo.js') in Node

// Every animation frame while playing:
const bpm = detector.update(performance.now(), Float32Array.of(bass, lowMid, upperMid)); // number or null
const beat = detector.beatAt(performance.now(), { continueWhenUncertain: true });       // null or { lit, confidence, boundary }
```

Band levels are normally produced by `LiveTempo.bandLevel()` from analyzer bins, but any non-negative levels with sharp attacks work, which is how the unit tests feed it synthetic beats.

## Tests

From the repository root, with Node.js 24+:

```powershell
node --test tests\tempo.test.cjs
```

The player's beat-light and tapping behavior is covered by browser tests that need the existing Playwright Chromium setup:

```powershell
node --test --test-name-pattern "beat light" tests\youtube-playlists.test.mjs
```
