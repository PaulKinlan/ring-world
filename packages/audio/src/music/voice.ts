// Zero-allocation procedural ambient pad & sparse motif synthesizer for `packages/audio/src/music`
// (`docs/design/25-audio.md` Choice A1(b): sparse ring-seeded ambient layer blooming on earned
// exploration moments and dissolving cleanly back into wind).
import {
  clamp01,
  clampFinite,
  DENORMAL_FLOOR,
  flushDenormal,
  safeSampleRate,
  TWO_PI,
} from '../soundscape/dsp.ts';
import {
  type AmbientMusicParams,
  emptyAmbientMusicParams,
  isMusicBloomKind,
  type MusicBloomKind,
  type MusicBloomOptions,
  type RingMusicProfile,
  sanitizeAmbientMusicParams,
  sanitizeMusicProfile,
} from './types.ts';

const PAD_VOICES = 6;
const MOTIF_SLOTS = 8;
const PEAK_CEILING = 0.52;
const SOFT_KNEE = 0.36;
const SILENCE_THRESHOLD = 1e-5;

function softLimit(x: number): number {
  const ax = Math.abs(x);
  if (ax <= SOFT_KNEE) return x;
  const headroom = PEAK_CEILING - SOFT_KNEE;
  return Math.sign(x) * (SOFT_KNEE + headroom * Math.tanh((ax - SOFT_KNEE) / headroom));
}

function semiRatio(semis: number): number {
  return 2 ** (semis / 12);
}

/**
 * Deterministic, zero-allocation ambient pad & sparse motif synthesizer.
 * Remains silent (`isActive === false`) between earned moments, blooms smoothly on
 * `triggerBloom(kind)`, adapts brightness & harmonic voicing to `daylight`/`eclipse`/`enclosure`,
 * and dissolves gently back into wind as `windIntensity` or `duck` rises.
 */
export class AmbientMusicVoice {
  readonly #sr: number;
  readonly #invSr: number;
  readonly #params: AmbientMusicParams;
  #profile: RingMusicProfile;

  // Pad harmonic partials (sub-fifth, root, fifth, mode tone, octave, shimmer).
  readonly #padPhase = new Float64Array(PAD_VOICES);
  readonly #padPhaseInc = new Float64Array(PAD_VOICES);
  readonly #padAmp = new Float64Array(PAD_VOICES);
  readonly #padPanL = new Float64Array(PAD_VOICES);
  readonly #padPanR = new Float64Array(PAD_VOICES);

  // Sparse motif bell/felt-harp voices.
  readonly #mActive = new Int32Array(MOTIF_SLOTS);
  readonly #mDelay = new Int32Array(MOTIF_SLOTS);
  readonly #mElapsed = new Int32Array(MOTIF_SLOTS);
  readonly #mAttack = new Int32Array(MOTIF_SLOTS);
  readonly #mReleaseRate = new Float64Array(MOTIF_SLOTS);
  readonly #mPhase = new Float64Array(MOTIF_SLOTS);
  readonly #mPhaseInc = new Float64Array(MOTIF_SLOTS);
  readonly #mOvertonePhase = new Float64Array(MOTIF_SLOTS);
  readonly #mOvertoneInc = new Float64Array(MOTIF_SLOTS);
  readonly #mAmp = new Float64Array(MOTIF_SLOTS);
  readonly #mPanL = new Float64Array(MOTIF_SLOTS);
  readonly #mPanR = new Float64Array(MOTIF_SLOTS);

  // Bloom envelope state: 0=idle, 1=attack, 2=hold, 3=dissolve.
  #envStage = 0;
  #envLevel = 0;
  #envPeak = 0;
  #envAttackStep = 0;
  #envHoldSamples = 0;
  #envDissolveMul = 0.9999;

  // Slow breath & analog drift LFOs.
  #breathPhase = 0;
  #driftPhase = 0;

  // Smoothed per-sample control slews to guarantee click-free transitions.
  #gainSlew = 0.55;
  #windDuckSlew = 1.0;
  #daylightSlew = 0.85;
  #eclipseSlew = 0;
  #enclosureSlew = 0;
  readonly #slewAlpha: number;

  // One-pole stereo warm lowpass state.
  #lpL = 0;
  #lpR = 0;

  #nextMotifSlot = 0;
  #lastBloomKind: MusicBloomKind = 'horizon';

  constructor(sampleRate: number, profile?: RingMusicProfile | null) {
    this.#sr = safeSampleRate(sampleRate);
    this.#invSr = 1 / this.#sr;
    this.#params = emptyAmbientMusicParams();
    this.#profile = sanitizeMusicProfile(profile);
    // ~120 ms smooth control slew so wind gusts, ducking, and eclipse transitions never click.
    this.#slewAlpha = 1 - Math.exp(-1 / (0.12 * this.#sr));
    this.#gainSlew = this.#params.gain;
    this.#daylightSlew = this.#params.daylight;
    this.#configurePadVoicing('horizon', 0);
  }

  get sampleRate(): number {
    return this.#sr;
  }

  get profile(): RingMusicProfile {
    return this.#profile;
  }

  get isActive(): boolean {
    if (this.#envStage !== 0 && this.#envLevel > SILENCE_THRESHOLD) return true;
    for (let i = 0; i < MOTIF_SLOTS; i++) {
      if (this.#mActive[i] !== 0) return true;
    }
    return false;
  }

  setProfile(profile: RingMusicProfile | null | undefined): void {
    this.#profile = sanitizeMusicProfile(profile);
    this.#configurePadVoicing(this.#lastBloomKind, 0);
  }

  setParams(patch: Readonly<Partial<AmbientMusicParams>> | null | undefined): void {
    sanitizeAmbientMusicParams(patch, this.#params);
  }

  reset(): void {
    this.#envStage = 0;
    this.#envLevel = 0;
    this.#envPeak = 0;
    this.#envHoldSamples = 0;
    this.#mActive.fill(0);
    this.#padPhase.fill(0);
    this.#lpL = 0;
    this.#lpR = 0;
    this.#breathPhase = 0;
    this.#driftPhase = 0;
  }

  #configurePadVoicing(kind: MusicBloomKind, panBias: number): void {
    const p = this.#profile;
    const intervals = p.intervals;
    const iv = (idx: number, fb: number): number => intervals[idx % intervals.length] ?? fb;

    // 6-partial contemplative harmonic stack tailored to the earned moment.
    let s0 = -5; // warm sub-fifth pedal
    const s1 = 0; // root
    let s2 = iv(4, 7); // fifth
    let s3 = iv(2, 4); // modal third / color
    const s4 = 12; // octave
    let s5 = 12 + iv(3, 7); // high shimmer overtone

    if (kind === 'dawn') {
      s3 = iv(5, 11); // radiant major-7 / 9 lift
      s5 = 14; // open ninth
    } else if (kind === 'arch-rise') {
      s0 = -12; // deep ring-scale sub-octave
      s2 = 7;
      s3 = 14;
      s5 = 19; // vaulted twelfth
    } else if (kind === 'eclipse') {
      s0 = -5;
      s2 = 5; // hushed suspended fourth
      s3 = 10; // veiled seventh
      s5 = 12;
    } else if (kind === 'overlook') {
      s3 = iv(3, 7);
      s5 = 12 + iv(1, 2);
    }

    const semis = [s0, s1, s2, s3, s4, s5];
    const baseAmps =
      kind === 'eclipse'
        ? [0.22, 0.24, 0.16, 0.12, 0.08, 0.05]
        : kind === 'arch-rise'
          ? [0.26, 0.24, 0.19, 0.15, 0.13, 0.09]
          : [0.18, 0.24, 0.18, 0.15, 0.11, 0.08];
    const spreads = [-0.28, 0.0, 0.24, -0.42, 0.36, -0.18];

    const shimmerCents = p.shimmerDepth * 9.0;
    for (let i = 0; i < PAD_VOICES; i++) {
      const detune = i === 5 ? shimmerCents : i === 3 ? -shimmerCents * 0.5 : 0;
      const hz = clampFinite(
        p.rootHz * semiRatio((semis[i] as number) + detune / 100),
        35,
        this.#sr * 0.42,
        p.rootHz,
      );
      this.#padPhaseInc[i] = TWO_PI * hz * this.#invSr;
      this.#padAmp[i] = baseAmps[i] as number;
      const pan = clampFinite((spreads[i] as number) + panBias * 0.5, -1, 1, 0);
      const angle = (pan + 1) * 0.25 * Math.PI;
      this.#padPanL[i] = Math.cos(angle);
      this.#padPanR[i] = Math.sin(angle);
    }
  }

  #spawnMotifNote(
    freqHz: number,
    delayS: number,
    attackS: number,
    decayS: number,
    amp: number,
    pan: number,
  ): void {
    const slot = this.#nextMotifSlot;
    this.#nextMotifSlot = (slot + 1) % MOTIF_SLOTS;

    const safeHz = clampFinite(freqHz, 60, this.#sr * 0.42, 220);
    const delaySamples = Math.max(0, Math.round(Math.max(0, delayS) * this.#sr));
    const attackSamples = Math.max(1, Math.round(Math.max(0.015, attackS) * this.#sr));
    const safeDecayS = Math.max(0.25, decayS);

    this.#mActive[slot] = 1;
    this.#mDelay[slot] = delaySamples;
    this.#mElapsed[slot] = 0;
    this.#mAttack[slot] = attackSamples;
    this.#mReleaseRate[slot] = Math.exp(-5.0 / (safeDecayS * this.#sr));
    this.#mPhase[slot] = 0;
    this.#mPhaseInc[slot] = TWO_PI * safeHz * this.#invSr;
    this.#mOvertonePhase[slot] = 0;
    this.#mOvertoneInc[slot] = TWO_PI * Math.min(safeHz * 2.0, this.#sr * 0.44) * this.#invSr;
    this.#mAmp[slot] = clampFinite(amp, 0, 0.45, 0.14);

    const safePan = clampFinite(pan, -1, 1, 0);
    const angle = (safePan + 1) * 0.25 * Math.PI;
    this.#mPanL[slot] = Math.cos(angle);
    this.#mPanR[slot] = Math.sin(angle);
  }

  /**
   * Triggers an earned ambient bloom (warm ring-seeded pad + sparse motif notes) that rises
   * smoothly and dissolves naturally back into silence/wind.
   */
  triggerBloom(kind: MusicBloomKind, opts?: MusicBloomOptions | null): void {
    if (!isMusicBloomKind(kind)) return;
    const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
    if (safeOpts.profile) {
      this.#profile = sanitizeMusicProfile(safeOpts.profile);
    }
    const intensity = clamp01(
      typeof safeOpts.intensity === 'number' && Number.isFinite(safeOpts.intensity)
        ? safeOpts.intensity
        : 0.78,
    );
    if (intensity <= 0.001) return;
    const panBias = clampFinite(safeOpts.pan, -1, 1, 0);

    this.#lastBloomKind = kind;
    this.#configurePadVoicing(kind, panBias);

    const p = this.#profile;
    const attackS =
      kind === 'arch-rise' ? 2.6 : kind === 'dawn' ? 2.4 : kind === 'eclipse' ? 2.0 : 1.6;
    const holdS =
      kind === 'arch-rise' ? 3.8 : kind === 'dawn' ? 3.2 : kind === 'eclipse' ? 2.8 : 2.2;
    const dissolveS = p.dissolveTailS * (kind === 'horizon' ? 0.75 : 1.0);

    this.#envPeak = Math.max(this.#envLevel, 0.25 + 0.75 * intensity);
    this.#envStage = 1;
    this.#envAttackStep = Math.max(1e-7, (this.#envPeak - this.#envLevel) / (attackS * this.#sr));
    this.#envHoldSamples = Math.max(1, Math.round(holdS * this.#sr));
    this.#envDissolveMul = Math.exp(-6.2 / (Math.max(1.0, dissolveS) * this.#sr));

    // Schedule 3–4 sparse motif notes derived from the ring's signature degrees.
    const degs = p.motifDegrees;
    const intervals = p.intervals;
    const noteCount = kind === 'horizon' ? 3 : 4;
    const octaveShift = kind === 'eclipse' ? 0 : 12;
    const stepS = p.motifStepS * (kind === 'overlook' ? 0.72 : kind === 'eclipse' ? 1.15 : 1.0);

    for (let i = 0; i < noteCount; i++) {
      const deg = degs[i % degs.length] ?? 0;
      const semi = (intervals[deg % intervals.length] ?? 0) + octaveShift;
      const hz = p.rootHz * semiRatio(semi);
      const delayS = 0.28 + i * stepS;
      const decayS = 2.6 + p.dissolveTailS * 0.35;
      const noteAmp = (0.14 - i * 0.015) * (0.45 + 0.55 * intensity);
      const notePan = clampFinite(panBias + (i % 2 === 0 ? -0.32 : 0.32), -1, 1, 0);
      this.#spawnMotifNote(hz, delayS, 0.065, decayS, noteAmp, notePan);
    }
  }

  /** Renders stereo samples into `left` and `right` (zero allocations, denormal/NaN-safe). */
  render(left: Float32Array, right: Float32Array): void {
    if (!(left instanceof Float32Array) || !(right instanceof Float32Array)) return;
    const frames = Math.min(left.length, right.length);
    if (frames <= 0) return;

    if (!this.isActive) {
      left.fill(0, 0, frames);
      right.fill(0, 0, frames);
      this.#lpL = 0;
      this.#lpR = 0;
      return;
    }

    const alpha = this.#slewAlpha;
    const targetGain = this.#params.gain;
    const targetWindDuck = (1 - 0.65 * this.#params.windIntensity) * (1 - 0.82 * this.#params.duck);
    const targetDaylight = this.#params.daylight;
    const targetEclipse = this.#params.eclipse;
    const targetEnclosure = this.#params.enclosure;
    const mono = this.#params.mono;

    const breathInc = TWO_PI * this.#profile.breathRateHz * this.#invSr;
    const driftInc = TWO_PI * 0.037 * this.#invSr;
    const driftRatioDepth = this.#profile.driftCents * 0.00057762265; // ln(2)/1200 per cent
    const baseBrightnessHz = this.#profile.brightnessHz;

    for (let i = 0; i < frames; i++) {
      this.#gainSlew += (targetGain - this.#gainSlew) * alpha;
      this.#windDuckSlew += (targetWindDuck - this.#windDuckSlew) * alpha;
      this.#daylightSlew += (targetDaylight - this.#daylightSlew) * alpha;
      this.#eclipseSlew += (targetEclipse - this.#eclipseSlew) * alpha;
      this.#enclosureSlew += (targetEnclosure - this.#enclosureSlew) * alpha;

      // Advance bloom envelope (attack -> hold -> dissolve -> idle).
      if (this.#envStage === 1) {
        this.#envLevel += this.#envAttackStep;
        if (this.#envLevel >= this.#envPeak) {
          this.#envLevel = this.#envPeak;
          this.#envStage = 2;
        }
      } else if (this.#envStage === 2) {
        this.#envHoldSamples--;
        if (this.#envHoldSamples <= 0) {
          this.#envStage = 3;
        }
      } else if (this.#envStage === 3) {
        this.#envLevel = flushDenormal(this.#envLevel * this.#envDissolveMul);
        if (this.#envLevel <= SILENCE_THRESHOLD) {
          this.#envLevel = 0;
          this.#envStage = 0;
        }
      }

      // Breath & gentle analog ring-age pitch drift.
      this.#breathPhase += breathInc;
      if (this.#breathPhase >= TWO_PI) this.#breathPhase -= TWO_PI;
      this.#driftPhase += driftInc;
      if (this.#driftPhase >= TWO_PI) this.#driftPhase -= TWO_PI;

      const breathMod = 0.84 + 0.16 * Math.sin(this.#breathPhase);
      const driftMul = 1 + driftRatioDepth * Math.sin(this.#driftPhase);

      let sumL = 0;
      let sumR = 0;

      // 1. Warm harmonic pad layer.
      if (this.#envLevel > SILENCE_THRESHOLD) {
        const padGain = this.#envLevel * breathMod;
        // Eclipse hushes top shimmer partials for an eerie stillness.
        const highWeight = 1 - 0.55 * this.#eclipseSlew;
        for (let v = 0; v < PAD_VOICES; v++) {
          let ph = (this.#padPhase[v] as number) + (this.#padPhaseInc[v] as number) * driftMul;
          if (ph >= TWO_PI) ph -= TWO_PI;
          this.#padPhase[v] = ph;

          const base = Math.sin(ph);
          // Tiny warm 2nd-harmonic saturation for felt-organ body without harshness.
          const warm = base + 0.08 * Math.sin(ph * 2);
          const partialScale = v >= 4 ? highWeight : 1;
          const s = warm * (this.#padAmp[v] as number) * partialScale * padGain;
          sumL += s * (this.#padPanL[v] as number);
          sumR += s * (this.#padPanR[v] as number);
        }
      }

      // 2. Sparse ring-seeded motif notes.
      for (let m = 0; m < MOTIF_SLOTS; m++) {
        if (this.#mActive[m] === 0) continue;
        const delay = this.#mDelay[m] as number;
        if (delay > 0) {
          this.#mDelay[m] = delay - 1;
          continue;
        }
        const elapsed = this.#mElapsed[m] as number;
        const attack = this.#mAttack[m] as number;
        let amp = this.#mAmp[m] as number;
        let env: number;
        if (elapsed < attack) {
          env = (elapsed + 1) / attack;
        } else {
          amp = flushDenormal(amp * (this.#mReleaseRate[m] as number));
          this.#mAmp[m] = amp;
          env = 1;
          if (amp <= SILENCE_THRESHOLD) {
            this.#mActive[m] = 0;
            continue;
          }
        }
        this.#mElapsed[m] = elapsed + 1;

        let ph = (this.#mPhase[m] as number) + (this.#mPhaseInc[m] as number) * driftMul;
        if (ph >= TWO_PI) ph -= TWO_PI;
        this.#mPhase[m] = ph;

        let oph = (this.#mOvertonePhase[m] as number) + (this.#mOvertoneInc[m] as number);
        if (oph >= TWO_PI) oph -= TWO_PI;
        this.#mOvertonePhase[m] = oph;

        // Warm bell/felt tone with soft octave shimmer that fades faster in dark/eclipse.
        const overtoneAmt =
          0.14 * (0.45 + 0.55 * this.#daylightSlew) * (1 - 0.5 * this.#eclipseSlew);
        const s = (Math.sin(ph) + overtoneAmt * Math.sin(oph)) * amp * env;
        sumL += s * (this.#mPanL[m] as number);
        sumR += s * (this.#mPanR[m] as number);
      }

      // 3. One-pole warm stereo lowpass modulated by daylight, eclipse, and enclosure.
      const cutoffHz = clampFinite(
        baseBrightnessHz *
          (0.45 + 0.55 * this.#daylightSlew) *
          (1 - 0.42 * this.#eclipseSlew) *
          (1 - 0.35 * this.#enclosureSlew),
        300,
        this.#sr * 0.4,
        1200,
      );
      const lpAlpha = 1 - Math.exp(-TWO_PI * cutoffHz * this.#invSr);
      this.#lpL = flushDenormal(this.#lpL + (sumL - this.#lpL) * lpAlpha);
      this.#lpR = flushDenormal(this.#lpR + (sumR - this.#lpR) * lpAlpha);

      const scale = this.#gainSlew * this.#windDuckSlew;
      let outL = softLimit(this.#lpL * scale);
      let outR = softLimit(this.#lpR * scale);
      if (mono) {
        const m = 0.5 * (outL + outR);
        outL = m;
        outR = m;
      }
      left[i] = flushDenormal(Math.abs(outL) > DENORMAL_FLOOR ? outL : 0);
      right[i] = flushDenormal(Math.abs(outR) > DENORMAL_FLOOR ? outR : 0);
    }
  }
}

/**
 * Offline deterministic stereo render of a single earned ambient bloom (useful for unit tests
 * and graceful `AudioBufferSourceNode` fallback when `AudioWorklet` is unavailable).
 */
export function renderMusicBloomToBuffers(
  profile: RingMusicProfile | null | undefined,
  kind: MusicBloomKind,
  sampleRate = 48_000,
  durationS = 4.0,
  params?: Readonly<Partial<AmbientMusicParams>> | null,
  bloomOpts?: MusicBloomOptions | null,
): { readonly left: Float32Array; readonly right: Float32Array; readonly sampleRate: number } {
  const sr = safeSampleRate(sampleRate);
  const dur = clampFinite(durationS, 0.05, 30, 4.0);
  const frames = Math.max(1, Math.round(sr * dur));
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  const voice = new AmbientMusicVoice(sr, profile);
  if (params) voice.setParams(params);
  voice.triggerBloom(kind, bloomOpts);
  voice.render(left, right);
  return { left, right, sampleRate: sr };
}
