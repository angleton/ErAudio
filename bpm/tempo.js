(() => {
  const sampleMs = 20;
  const minLag = Math.ceil(60000 / (200 * sampleMs));
  const maxLag = Math.ceil(60000 / (55 * sampleMs));
  const weights = [0.65, 0.25, 0.1];
  const onsetFloor = 0.001;
  const confidenceHoldMs = 3000;
  const maxInterpolationMs = 120;
  const maxGapMs = 500;
  const tempoHintMs = 60000;
  const tempoHintFadeMs = 30000;
  const tapFullWeightMs = 10000;
  const phaseConfidence = 0.45;
  const phaseWindowFraction = 0.25;
  const phaseCorrection = 0.15;
  const maxPhaseCorrectionMs = 15;
  const beatFlashMs = 100;
  const beatBpmTolerance = 0.08;
  const structureSamples = 2500;
  const structureContrast = 1.15;
  const analyzerFftSize = 4096;
  const bandEdgesHz = [35, 180, 600, 3500];
  const tapMaxGapMs = 2500;
  const tapMaxCount = 8;
  const steadyTapCount = 4;
  const steadyTapTolerance = 0.12;

  function phaseDifference(time, reference, period) {
    return ((time - reference + period / 2) % period + period) % period - period / 2;
  }

  function tempoHintStrength(hint, now) {
    return hint ? hint.strength * Math.min(1, Math.max(0, (hint.expiresAt - now) / tempoHintFadeMs)) : 0;
  }

  function estimateBeatPhase(onsets, lastSample, bpm, now, hint, strength) {
    const period = 60000 / bpm;
    let total = 0;
    let nearby = 0;
    let weighted = 0;
    let cosine = 0;
    let sine = 0;
    for (let index = 0; index < onsets.length; index++) {
      const onset = onsets[index];
      if (!(onset > 0)) continue;
      const time = lastSample - (onsets.length - 1 - index) * sampleMs;
      const distance = hint ? Math.abs(phaseDifference(time, hint.phase, period)) : 0;
      const proximity = hint ? Math.max(0, 1 - distance / (period * phaseWindowFraction)) : 0;
      total += onset;
      if (hint && distance <= period * phaseWindowFraction) nearby += onset;
      const weight = onset * (1 + 3 * strength * proximity);
      const angle = 2 * Math.PI * phaseDifference(time, now, period) / period;
      weighted += weight;
      cosine += weight * Math.cos(angle);
      sine += weight * Math.sin(angle);
    }
    if (!total || (hint && nearby / total < 0.2)
      || Math.hypot(cosine, sine) / weighted < phaseConfidence) return null;
    return now + Math.atan2(sine, cosine) * period / (2 * Math.PI);
  }

  function estimateTempo(onsets, hintBpm, hintStrength) {
    const observed = onsets.filter((value) => value !== null);
    const mean = observed.reduce((sum, value) => sum + value, 0) / observed.length;
    const signal = onsets.slice(1, -1).map((value, i) => {
      const before = onsets[i];
      const after = onsets[i + 2];
      return before === null || value === null || after === null ? null : (before + 2 * value + after) / 4 - mean;
    });
    const scores = [];
    for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
      let a2 = 0, b2 = 0, cross = 0;
      let pairs = 0;
      for (let i = lag; i < signal.length; i++) {
        const a = signal[i];
        const b = signal[i - lag];
        if (a === null || b === null) continue;
        a2 += a * a;
        b2 += b * b;
        cross += a * b;
        pairs++;
      }
      scores[lag] = pairs >= (signal.length - lag) * 0.75 ? cross / Math.sqrt(a2 * b2) || 0 : 0;
    }
    const peaks = [];
    for (let lag = minLag; lag <= maxLag; lag++) {
      if (scores[lag] > scores[lag - 1] && scores[lag] >= scores[lag + 1]) peaks.push(lag);
    }
    const best = Math.max(0, ...peaks.map((lag) => scores[lag]));
    // Prefer the first strong repeat over an equally convincing multiple (half tempo).
    let peak = peaks.find((lag) => scores[lag] >= Math.max(0.38, best * 0.88));
    if (peak === undefined) return null;
    // Alternating accents favor the two-beat lag; use the shorter lag only if it has its own peak.
    const half = peaks.find((lag) => Math.abs(2 * lag - peak) <= 2
      && scores[lag] >= Math.max(0.34, scores[peak] * 0.45));
    if (half !== undefined) peak = half;
    if (hintBpm !== undefined && hintStrength > 0) {
      // Taps favor weaker audio-supported peaks, with the advantage fading over time.
      const minimumScore = Math.max(0.25, best * 0.35, scores[peak] - best * 0.65 * hintStrength);
      const hinted = peaks.filter((lag) => scores[lag] >= minimumScore
        && Math.abs(60000 / (lag * sampleMs) - hintBpm) <= hintBpm * 0.08)
        .sort((a, b) => scores[b] - scores[a])[0];
      if (hinted !== undefined) peak = hinted;
    }
    const left = scores[peak - 1];
    const center = scores[peak];
    const right = scores[peak + 1];
    const refined = peak + (left - right) / (2 * (left - 2 * center + right));
    const bpm = 60000 / (refined * sampleMs);
    return Math.max(55, Math.min(200, Math.round(bpm)));
  }

  function estimateStructure(onsets, lastSample, beat) {
    const period = 60000 / beat.bpm;
    const firstSample = lastSample - (onsets.length - 1) * sampleMs;
    const beats = new Map();
    for (let index = 0; index < onsets.length; index++) {
      const onset = onsets[index];
      if (onset === null) continue;
      const time = firstSample + index * sampleMs;
      const number = Math.round((time - beat.phase) / period);
      if (Math.abs(time - (beat.phase + number * period)) > period * phaseWindowFraction) continue;
      if (!beats.has(number)) beats.set(number, { energy: 0, samples: 0 });
      const observed = beats.get(number);
      observed.energy += onset;
      observed.samples++;
    }
    const slots = (size, eligible = () => true) => {
      const sums = new Array(size).fill(0);
      const counts = new Array(size).fill(0);
      for (const [number, observed] of beats) {
        const time = beat.phase + number * period;
        if (time - period * phaseWindowFraction < firstSample
          || time + period * phaseWindowFraction > lastSample
          || observed.samples < period * phaseWindowFraction * 2 / sampleMs * 0.75
          || !eligible(number)) continue;
        const slot = ((number % size) + size) % size;
        sums[slot] += observed.energy;
        counts[slot]++;
      }
      return sums.map((sum, index) => counts[index] >= 2 ? sum / counts[index] : null);
    };
    const strongest = (values) => {
      if (values.some((value) => value === null)) return null;
      const ranked = values.map((value, index) => ({ value, index })).sort((a, b) => b.value - a.value);
      return ranked[0].value > 0 && ranked[0].value > ranked[1].value * structureContrast ? ranked[0].index : null;
    };
    const bar = strongest(slots(4));
    if (bar === null) return null;
    const phraseScores = slots(16, (number) => ((number % 4) + 4) % 4 === bar);
    const phrase = strongest([0, 4, 8, 12].map((offset) => phraseScores[(bar + offset) % 16]));
    return {
      phase: beat.phase + bar * period,
      phrasePhase: phrase === null ? null : beat.phase + ((bar + phrase * 4) % 16) * period,
      bpm: beat.bpm,
    };
  }

  class LiveTempo {
    constructor() {
      this.reset();
    }

    static get analyzerFftSize() {
      return analyzerFftSize;
    }

    // Bin boundaries for the bass, low-mid, and upper-mid bands that update() expects.
    static bandBins(sampleRate, binCount) {
      return bandEdgesHz.map((hz) => Math.min(binCount, Math.ceil(hz * analyzerFftSize / sampleRate)));
    }

    static addTap(taps, now) {
      if (taps.length && now - taps[taps.length - 1] > tapMaxGapMs) taps.length = 0;
      taps.push(now);
      if (taps.length > tapMaxCount) taps.shift();
    }

    static tapBpm(taps) {
      if (taps.length < 2) return null;
      const bpm = 60000 / ((taps[taps.length - 1] - taps[0]) / (taps.length - 1));
      return Number.isFinite(bpm) && bpm > 0 ? bpm : null;
    }

    // Returns the tempo of the latest taps only when they are evenly spaced.
    static steadyTapBpm(taps) {
      if (taps.length < steadyTapCount) return null;
      const recent = taps.slice(-steadyTapCount);
      const intervals = recent.slice(1).map((tap, index) => tap - recent[index]);
      const average = (recent.at(-1) - recent[0]) / intervals.length;
      if (!(average > 0)) return null;
      return intervals.every((interval) => Math.abs(interval - average) <= average * steadyTapTolerance)
        ? 60000 / average : null;
    }

    static bandLevel(bins, start, end) {
      let power = 0;
      for (let bin = start; bin < end; bin++) power += 10 ** (bins[bin] / 10);
      // Log compression preserves changes in loud bands without clipping their peaks.
      return Math.log10(1 + power * 1e8) / 6.5;
    }

    reset({ preserveBeat = false, preserveTapHint = false } = {}) {
      const lastBeat = preserveBeat ? this.lastBeat : null;
      const tempoHint = preserveTapHint ? this.tempoHint : null;
      const beatHint = preserveTapHint ? this.beatHint : null;
      this.previous = null;
      this.onsets = [];
      this.structureOnsets = [];
      this.lastOnset = -Infinity;
      this.lastConfidentAt = -Infinity;
      this.nextEstimate = 0;
      this.bpm = null;
      this.audioBpm = null;
      this.tempoSource = null;
      this.tempoHint = tempoHint;
      this.beatHint = beatHint;
      this.audioBeat = null;
      this.structure = null;
      this.lastBeat = lastBeat;
    }

    clearTempoHint() {
      this.tempoHint = null;
    }

    setTempoHint(bpm, duration = tapFullWeightMs, now = this.previous?.now) {
      if (!Number.isFinite(now) || !Number.isFinite(duration) || duration < 0
        || !Number.isFinite(bpm) || bpm < 55 || bpm > 200) return;
      const strength = Math.min(1, duration / tapFullWeightMs);
      this.tempoHint = { bpm, strength, expiresAt: now + tempoHintMs };
      this.nextEstimate = 0;
    }

    setBeatTapHint(bpm, now) {
      if (!Number.isFinite(now) || !Number.isFinite(bpm) || bpm < 55 || bpm > 200) return;
      this.beatHint = { bpm, phase: now, expiresAt: now + tempoHintMs, confirmedAt: -Infinity,
        playback: { bpm, phase: now } };
    }

    rememberBeat(bpm, phase) {
      if (!Number.isFinite(phase) || !Number.isFinite(bpm) || bpm < 55 || bpm > 200) return;
      this.lastBeat = { bpm, phase };
    }

    scaleBeat(factor, now) {
      if (!Number.isFinite(factor) || factor <= 0 || !Number.isFinite(now)) return;
      const scale = (beat) => {
        const period = 60000 / beat.bpm;
        beat.phase += Math.round((now - beat.phase) / period) * period;
        beat.bpm *= factor;
      };
      if (this.lastBeat) scale(this.lastBeat);
      if (this.tempoHint) this.tempoHint.bpm *= factor;
      if (this.beatHint) {
        scale(this.beatHint);
        scale(this.beatHint.playback);
        this.beatHint.confirmedAt = -Infinity;
      }
    }

    beatAt(now, { continueWhenUncertain = false, preferTapTempo = false } = {}) {
      if (!Number.isFinite(now)) return null;
      const hint = this.beatHint && now < this.beatHint.expiresAt ? this.beatHint : null;
      const audio = this.audioBeat && this.bpm !== null
        && Math.abs(this.audioBeat.bpm - this.bpm) <= this.bpm * beatBpmTolerance
        && now - this.audioBeat.confirmedAt < confidenceHoldMs ? this.audioBeat : null;
      const manual = preferTapTempo && this.lastBeat ? this.lastBeat : null;
      let beat = manual || audio;
      if (!manual && hint) {
        beat = hint.playback;
        const bpm = this.bpm ?? hint.bpm;
        if (beat.bpm !== bpm) {
          const period = 60000 / beat.bpm;
          beat.phase += Math.round((now - beat.phase) / period) * period;
          beat.bpm = bpm;
        }
      }
      if (beat) {
        this.rememberBeat(beat.bpm, beat.phase);
      } else if (continueWhenUncertain) {
        if (this.bpm !== null && (!this.lastBeat
          || Math.abs(this.lastBeat.bpm - this.bpm) > this.bpm * beatBpmTolerance)) {
          this.rememberBeat(this.bpm, now);
        }
        beat = this.lastBeat;
      }
      if (!beat) return null;
      const period = 60000 / beat.bpm;
      const offset = phaseDifference(now, beat.phase, period);
      const manualConfirmed = manual && hint && Math.abs(manual.bpm - hint.bpm) <= hint.bpm * beatBpmTolerance
        && Math.abs(phaseDifference(manual.phase, hint.phase, 60000 / hint.bpm)) <= 60000 / hint.bpm * phaseWindowFraction;
      const result = {
        lit: Math.abs(offset) < beatFlashMs / 2,
        confidence: manual && !manualConfirmed || !hint && !audio
          || hint && now - hint.confirmedAt >= confidenceHoldMs ? 'uncertain' : 'estimated',
      };
      const structure = this.structure;
      const structurePeriod = structure ? 60000 / structure.bpm : 0;
      if (result.lit && result.confidence === 'estimated' && structure
        && Math.abs(structure.bpm - beat.bpm) <= beat.bpm * beatBpmTolerance
        && Math.abs(phaseDifference(now, structure.phase, structurePeriod)) <= structurePeriod * phaseWindowFraction) {
        const beatNumber = Math.round((now - structure.phase) / structurePeriod);
        if (((beatNumber % 4) + 4) % 4 === 3) {
          result.boundary = structure.phrasePhase !== null
            && ((Math.round((now - structure.phrasePhase) / structurePeriod) % 16) + 16) % 16 === 15
            ? 'phrase' : 'bar';
        }
      }
      return result;
    }

    update(now, bands) {
      const gap = this.previous ? now - this.previous.now : 0;
      if (gap < 0 || gap > maxGapMs) this.reset({ preserveBeat: true });
      if (!this.previous) {
        this.previous = { now, bands: bands.slice() };
        this.grid = bands.slice();
        this.nextSample = now + sampleMs;
        return null;
      }
      const { now: previousTime, bands: previousBands } = this.previous;
      // Skip missed frames rather than inventing beat energy across the gap.
      if (gap > maxInterpolationMs) this.grid.set(bands);
      while (this.nextSample <= now) {
        if (gap > maxInterpolationMs) {
          this.onsets.push(null);
          this.structureOnsets.push(null);
        } else {
          const fraction = (this.nextSample - previousTime) / (now - previousTime);
          let flux = 0;
          for (let i = 0; i < weights.length; i++) {
            const value = previousBands[i] + fraction * (bands[i] - previousBands[i]);
            flux += weights[i] * Math.max(0, value - this.grid[i]);
            this.grid[i] = value;
          }
          const onset = Math.max(0, flux - onsetFloor);
          this.onsets.push(onset);
          this.structureOnsets.push(onset);
          if (flux > onsetFloor) this.lastOnset = this.nextSample;
        }
        if (this.onsets.length > 500) this.onsets.shift();
        if (this.structureOnsets.length > structureSamples) this.structureOnsets.shift();
        this.nextSample += sampleMs;
      }
      this.previous.now = now;
      this.previous.bands.set(bands);
      if (now - this.lastOnset <= 2000 && this.onsets.length >= 300 && now >= this.nextEstimate) {
        this.nextEstimate = now + 1000;
        const hint = this.tempoHint;
        const strength = tempoHintStrength(hint, now);
        const estimate = estimateTempo(this.onsets, hint?.bpm, strength);
        if (estimate !== null) {
          this.audioBpm = estimate;
          this.lastConfidentAt = now;
          const lastSample = this.nextSample - sampleMs;
          const phase = estimateBeatPhase(this.onsets, lastSample, estimate, now, null, 0);
          if (phase !== null) {
            this.audioBeat = { bpm: estimate, phase, confirmedAt: now };
          } else if (this.audioBeat
            && Math.abs(this.audioBeat.bpm - estimate) <= estimate * beatBpmTolerance) {
            this.audioBeat.confirmedAt = now;
          }
          this.structure = this.audioBeat && Math.abs(this.audioBeat.bpm - estimate) <= estimate * beatBpmTolerance
            ? estimateStructure(this.structureOnsets, lastSample, this.audioBeat) : null;
          const beatHint = this.beatHint;
          if (beatHint && now < beatHint.expiresAt && Math.abs(estimate - beatHint.bpm) <= beatHint.bpm * 0.08) {
            const strength = Math.min(1, Math.max(0, (beatHint.expiresAt - now) / tempoHintFadeMs));
            const guided = estimateBeatPhase(this.onsets, lastSample, beatHint.bpm, now, beatHint, strength);
            if (guided !== null) {
              const difference = phaseDifference(guided, beatHint.phase, 60000 / beatHint.bpm);
              if (Math.abs(difference) <= 60000 / beatHint.bpm * phaseWindowFraction) {
                const correction = Math.max(-maxPhaseCorrectionMs, Math.min(maxPhaseCorrectionMs, difference * phaseCorrection));
                beatHint.phase += correction;
                beatHint.playback.phase += correction;
                beatHint.confirmedAt = now;
              }
            }
          }
        }
      }
      if (now - this.lastOnset > 2000 || now - this.lastConfidentAt >= confidenceHoldMs) {
        if (this.audioBpm !== null) this.structureOnsets = [];
        this.audioBpm = null;
        this.structure = null;
      }
      const hint = this.tempoHint;
      const strength = tempoHintStrength(hint, now);
      this.tempoSource = this.audioBpm === null ? (strength > 0 ? 'tap' : null) : (strength > 0 ? 'guided' : 'audio');
      this.bpm = this.audioBpm === null ? (strength > 0 ? Math.round(hint.bpm) : null)
        : Math.round(this.audioBpm + (hint ? hint.bpm - this.audioBpm : 0) * strength);
      return this.bpm;
    }
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = LiveTempo;
  else globalThis.ErAudioLiveTempo = LiveTempo;
})();
