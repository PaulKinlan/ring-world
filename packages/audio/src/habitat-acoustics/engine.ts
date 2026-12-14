// Zero-allocation Habitat & Biome Micro-Soundscape DSP (`HabitatAcousticsEngine`),
// consolidated onto shared Fixed-Width v128 SIMD kernels (`noise-svf-simd` + `fdn-simd`).
import { airDensityScale } from '../ambience/params.ts';
import { clamp01, flushDenormal, nextXorshift32, softLimitKnee } from '../dsp-wasm/dsp-shared.ts';
import {
  emptyHabitatAcousticsParams,
  type HabitatAcousticProfile,
  type HabitatAcousticsParams,
  type HabitatBiomeKind,
  type HabitatRingInput,
  habitatProfileFromRing,
  sanitizeHabitatAcousticsParams,
  sanitizeHabitatProfile,
} from './types.ts';
import {
  createHabitatAcousticsFdn,
  createHabitatAcousticsNsvf,
  FDN_F32_CEIL,
  FDN_F32_DAMP,
  FDN_F32_FB4,
  FDN_F32_IN_LW4,
  FDN_F32_IN_RW4,
  FDN_F32_KNEE,
  FDN_F32_PEAK,
  FDN_F32_WET,
  FDN_F32_WET_ALPHA,
  FDN_F32_WET_TGT,
  FDN_I32_HAS_RIGHT,
  FDN_I32_MODE,
  FDN_I32_MONO,
  type FdnSimdInstance,
  HABITAT_ACOUSTICS_CHUNK_FRAMES,
  HABITAT_ACOUSTICS_WORKLET_FRAMES,
  isHabitatAcousticsWasmDisabledForTest,
  type NoiseSvfSimdInstance,
  NSVF_AUX_ACTIVE,
  NSVF_AUX_DECAY,
  NSVF_AUX_ENV,
  NSVF_AUX_INC,
  NSVF_AUX_PANL,
  NSVF_AUX_PANR,
  NSVF_AUX_PHASE,
  NSVF_AUX_SWEEP,
  NSVF_AUX_TARGET,
  NSVF_F32_CEIL,
  NSVF_F32_KNEE,
  NSVF_F32_MASTER_ALPHA,
  NSVF_F32_MASTER_ENV,
  NSVF_F32_MASTER_TGT,
  NSVF_F32_PEAK,
  NSVF_I32_AUX_QUADS,
  NSVF_I32_CASCADE2,
  NSVF_I32_MONO,
  runFdnSimdTs,
  runNoiseSvfSimdTs,
} from './wasm/runtime.ts';

const TWO_PI = Math.PI * 2;
const SOFT_KNEE = 0.68;
const PEAK_CEILING = 0.9;
const FDN_BASE_DELAYS_48K = [547, 739, 983, 1307] as const;

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

const BIOME_WEIGHTS: Readonly<Record<HabitatBiomeKind, readonly [number, number, number, number]>> =
  {
    forest: [1.0, 1.0, 0.85, 0.15],
    meadow: [0.85, 0.45, 1.0, 0.1],
    wetland: [0.75, 0.65, 1.15, 0.45],
    coast: [0.45, 0.25, 0.4, 1.0],
    alpine: [0.3, 0.2, 0.15, 0.05],
    tundra: [0.15, 0.1, 0.05, 0.1],
    arid: [0.18, 0.08, 0.55, 0.05],
  };

function biomeWeights(biome: HabitatBiomeKind): readonly [number, number, number, number] {
  return BIOME_WEIGHTS[biome];
}

export interface HabitatAcousticsEngineOptions {
  readonly sampleRate?: number;
  readonly ring?: HabitatRingInput | null;
  readonly profile?: HabitatAcousticProfile | null;
  readonly initialParams?: Readonly<Partial<HabitatAcousticsParams>>;
}

export class HabitatAcousticsEngine {
  readonly #sr: number;
  readonly #invSr: number;
  readonly #smoothAlpha: number;

  #profile: HabitatAcousticProfile;
  #params: HabitatAcousticsParams;
  readonly #nsvf: NoiseSvfSimdInstance;
  readonly #fdn: FdnSimdInstance;
  readonly #fdnLens: readonly [number, number, number, number];
  #fdnFeedback = 0;
  #fdnDampAlpha = 0.25;
  #targetsDirty = true;

  #rng: number;
  #nextChirpSamples: number;
  #chorusPulsePhase = 0;
  #peakAbs = 0;

  constructor(opts: HabitatAcousticsEngineOptions = {}) {
    const rawSr = opts.sampleRate ?? 48_000;
    this.#sr = Number.isFinite(rawSr) && rawSr >= 8_000 && rawSr <= 192_000 ? rawSr : 48_000;
    this.#invSr = 1 / this.#sr;
    this.#smoothAlpha = 1 - Math.exp(-1 / (0.025 * this.#sr));

    this.#profile = opts.profile
      ? sanitizeHabitatProfile(opts.profile)
      : habitatProfileFromRing(opts.ring);
    this.#params = sanitizeHabitatAcousticsParams(
      opts.initialParams,
      emptyHabitatAcousticsParams(),
    );

    const srScale = this.#sr / 48_000;
    const l0 = Math.max(32, Math.round(FDN_BASE_DELAYS_48K[0] * srScale));
    const l1 = Math.max(41, Math.round(FDN_BASE_DELAYS_48K[1] * srScale));
    const l2 = Math.max(53, Math.round(FDN_BASE_DELAYS_48K[2] * srScale));
    const l3 = Math.max(67, Math.round(FDN_BASE_DELAYS_48K[3] * srScale));
    this.#fdnLens = [l0, l1, l2, l3];

    const seed = (this.#profile.seed === 0 ? 0x6d2b_79f5 : this.#profile.seed >>> 0) >>> 0;
    this.#rng = seed;
    this.#nextChirpSamples = Math.floor(0.22 * this.#sr);

    this.#nsvf = createHabitatAcousticsNsvf(seed);
    this.#fdn = createHabitatAcousticsFdn(this.#fdnLens);
    this.#initKernels();
    this.#recomputeFdnCoeffs();
  }

  #initKernels(): void {
    const nsvf = this.#nsvf;
    nsvf.i32[NSVF_I32_CASCADE2] = 0;
    nsvf.i32[NSVF_I32_AUX_QUADS] = 1; // slots 0..1 chorus, 2..3 chirps
    nsvf.f32[NSVF_F32_MASTER_ALPHA] = this.#smoothAlpha;

    // Initialize chorus continuous aux lanes (0..1)
    for (let s = 0; s < 2; s++) {
      nsvf.i32[NSVF_AUX_ACTIVE + s] = -1;
      nsvf.f32[NSVF_AUX_SWEEP + s] = 1.0;
      nsvf.f32[NSVF_AUX_ENV + s] = 0;
      nsvf.f32[NSVF_AUX_DECAY + s] = this.#smoothAlpha;
    }
    nsvf.f32[NSVF_AUX_PANL + 0] = 0.72;
    nsvf.f32[NSVF_AUX_PANR + 0] = 0.55;
    nsvf.f32[NSVF_AUX_PANL + 1] = 0.55;
    nsvf.f32[NSVF_AUX_PANR + 1] = 0.72;

    const fdn = this.#fdn;
    fdn.i32[FDN_I32_MODE] = 1;
    fdn.i32[FDN_I32_HAS_RIGHT] = 1;
    fdn.f32[FDN_F32_WET_ALPHA] = 1.0;
    fdn.f32[FDN_F32_KNEE] = SOFT_KNEE;
    fdn.f32[FDN_F32_CEIL] = PEAK_CEILING;
    fdn.f32[FDN_F32_IN_LW4 + 0] = 0.5;
    fdn.f32[FDN_F32_IN_LW4 + 1] = 0.0;
    fdn.f32[FDN_F32_IN_LW4 + 2] = 0.35;
    fdn.f32[FDN_F32_IN_LW4 + 3] = 0.15;
    fdn.f32[FDN_F32_IN_RW4 + 0] = 0.0;
    fdn.f32[FDN_F32_IN_RW4 + 1] = 0.5;
    fdn.f32[FDN_F32_IN_RW4 + 2] = 0.15;
    fdn.f32[FDN_F32_IN_RW4 + 3] = 0.35;
  }

  get profile(): Readonly<HabitatAcousticProfile> {
    return this.#profile;
  }

  get params(): Readonly<HabitatAcousticsParams> {
    return this.#params;
  }

  get peakAbs(): number {
    return this.#peakAbs;
  }

  get activeChirps(): number {
    const i32 = this.#nsvf.i32;
    return (i32[NSVF_AUX_ACTIVE + 2] !== 0 ? 1 : 0) + (i32[NSVF_AUX_ACTIVE + 3] !== 0 ? 1 : 0);
  }

  setParams(patch: Readonly<Partial<HabitatAcousticsParams>> | null | undefined): void {
    this.#params = sanitizeHabitatAcousticsParams(patch, this.#params);
    this.#targetsDirty = true;
  }

  setProfile(profile: Readonly<Partial<HabitatAcousticProfile>> | null | undefined): void {
    this.#profile = sanitizeHabitatProfile(profile, this.#profile);
    this.#recomputeFdnCoeffs();
    this.#targetsDirty = true;
    if (!this.#profile.isEnclosedCylinder || this.#profile.rt60S <= 0) {
      this.#fdn.resetDelays();
    }
  }

  setRing(ring: HabitatRingInput | null | undefined): HabitatAcousticProfile {
    const next = habitatProfileFromRing(ring);
    this.setProfile(next);
    return next;
  }

  reset(): void {
    const seed = (this.#profile.seed === 0 ? 0x6d2b_79f5 : this.#profile.seed >>> 0) >>> 0;
    this.#rng = seed;
    this.#nextChirpSamples = Math.floor(0.22 * this.#sr);
    this.#chorusPulsePhase = 0;
    this.#peakAbs = 0;
    this.#nsvf.reset(seed);
    this.#fdn.resetDelays();
    this.#initKernels();
    this.#targetsDirty = true;
  }

  #syncTargets(chunk: number): void {
    const p = this.#params;
    const prof = this.#profile;
    const invSr = this.#invSr;
    const a = this.#smoothAlpha;
    const nsvf = this.#nsvf;
    const motionScale = p.reducedMotion ? 0.45 : 1.0;

    if (this.#targetsDirty) {
      nsvf.i32[NSVF_I32_MONO] = p.mono ? 1 : 0;
      const airScale = this.#targetAirScale();
      const stormDuck = 1 - 0.85 * p.stormIntensity;
      nsvf.f32[NSVF_F32_MASTER_TGT] = p.gain * airScale * stormDuck;
      nsvf.f32[NSVF_F32_MASTER_ENV] =
        nsvf.f32[NSVF_F32_MASTER_ENV] ?? p.gain * airScale * stormDuck;

      // Band 0: Canopy leaf rustle (bandpass, 0 DC)
      nsvf.configureBand1(0, this.#sr, {
        cutoffHz: 1150,
        q: 0.75,
        bpW: 1.0,
        targetEnv: this.#targetCanopyLevel() * 0.22,
        alpha: a,
        panL: 0.85,
        panR: 0.65,
        pinkMul: 1.0,
        pinkGain: 0.65,
        lfoHz: 0.16 * motionScale,
        lfoDepth: 0.25,
      });

      // Band 1: Coastal surf & wave wash (bandpass, 0 DC)
      const bCoast = biomeWeights(p.biome)[3];
      nsvf.configureBand1(1, this.#sr, {
        cutoffHz: 380,
        q: 0.65,
        bpW: 1.0,
        targetEnv: this.#targetCoastLevel() * bCoast * 0.28,
        alpha: a,
        panL: 0.7,
        panR: 0.75,
        pinkMul: 1.0,
        pinkGain: 0.7,
        lfoHz: p.reducedMotion ? 0.07 : 0.14,
        lfoDepth: 0.35,
      });

      // Band 2: High-altitude thin wind whistle (> 600 m AGL)
      const whistleHz = 680 + Math.min(500, Math.max(0, p.aglM - 600) * 0.16);
      nsvf.configureBand1(2, this.#sr, {
        cutoffHz: whistleHz,
        q: 9.5,
        bpW: 1.0,
        targetEnv: this.#targetWhistleLevel() * 0.14,
        alpha: a,
        panL: 0.65,
        panR: 0.65,
        lfoHz: 0.11 * motionScale,
        lfoDepth: 0.2,
      });

      nsvf.f32[NSVF_AUX_INC + 0] = prof.chorusPitchHz * invSr;
      nsvf.f32[NSVF_AUX_INC + 1] = prof.chorusPitchHz * 1.118 * invSr;
      this.#targetsDirty = false;
    }

    // Update chorus twilight pulse modulation per chunk
    const pulseInc = TWO_PI * (p.reducedMotion ? 2.2 : 4.6) * invSr;
    this.#chorusPulsePhase = (this.#chorusPulsePhase + pulseInc * chunk) % TWO_PI;
    const pulse = 0.55 + 0.45 * Math.sin(this.#chorusPulsePhase);
    const chorusLvl = this.#targetChorusLevel() * 0.095 * pulse;
    nsvf.f32[NSVF_AUX_TARGET + 0] = chorusLvl;
    nsvf.f32[NSVF_AUX_TARGET + 1] = chorusLvl * 0.85;
  }

  #maybeTriggerChirp(chunk: number): void {
    const p = this.#params;
    const bBird = biomeWeights(p.biome)[0];
    const birdDay = smoothstep(0.28, 0.55, p.daylight);
    const birdAlt = 1 - smoothstep(18, 85, p.aglM);
    const birdActivity =
      bBird * birdDay * birdAlt * clamp01(p.forestCanopy * 0.75 + p.meadowOpenness * 0.65);
    if (birdActivity <= 0.05) return;

    this.#nextChirpSamples -= chunk;
    if (this.#nextChirpSamples > 0) return;

    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    const slot = i32[NSVF_AUX_ACTIVE + 2] === 0 ? 2 : i32[NSVF_AUX_ACTIVE + 3] === 0 ? 3 : -1;

    let rng = nextXorshift32(this.#rng);
    const u0 = (rng >>> 0) / 0x1_0000_0000;
    rng = nextXorshift32(rng);
    const u1 = (rng >>> 0) / 0x1_0000_0000;
    rng = nextXorshift32(rng);
    const u2 = (rng >>> 0) / 0x1_0000_0000;
    rng = nextXorshift32(rng);
    const u3 = (rng >>> 0) / 0x1_0000_0000;
    this.#rng = rng;

    if (slot >= 2) {
      const baseHz = (1_450 + u0 * 1_650) * this.#profile.birdPitchScale;
      const durS = 0.045 + u1 * 0.07;
      const sweepPerSample = Math.exp(((u2 - 0.35) * 0.45) / (durS * this.#sr));
      const pan = (u3 * 2 - 1) * 0.8;
      const angle = (pan + 1) * 0.25 * Math.PI;
      i32[NSVF_AUX_ACTIVE + slot] = -1;
      f32[NSVF_AUX_PHASE + slot] = 0;
      f32[NSVF_AUX_INC + slot] = baseHz * this.#invSr;
      f32[NSVF_AUX_SWEEP + slot] = sweepPerSample;
      f32[NSVF_AUX_ENV + slot] = 0.095 * birdActivity;
      f32[NSVF_AUX_DECAY + slot] = Math.exp(-4.8 / (durS * this.#sr));
      f32[NSVF_AUX_TARGET + slot] = -1;
      f32[NSVF_AUX_PANL + slot] = Math.cos(angle);
      f32[NSVF_AUX_PANR + slot] = Math.sin(angle);
    }

    this.#nextChirpSamples = Math.floor((0.18 + u3 * (0.44 - 0.25 * birdActivity)) * this.#sr);
  }

  processCylinderTail(
    inL: Float32Array,
    inR: Float32Array,
    outL: Float32Array,
    outR: Float32Array,
    frames = Math.min(inL.length, inR.length, outL.length, outR.length),
  ): void {
    const n = Math.min(frames, inL.length, inR.length, outL.length, outR.length);
    if (n <= 0) return;

    const wet = this.#targetReverbWet();
    if (wet <= 1e-5 || this.#fdnFeedback <= 1e-5) {
      outL.fill(0, 0, n);
      outR.fill(0, 0, n);
      return;
    }

    const fdn = this.#fdn;
    const f32 = fdn.f32;
    fdn.i32[FDN_I32_MODE] = 1;
    fdn.i32[FDN_I32_MONO] = 0;
    fdn.i32[FDN_I32_HAS_RIGHT] = 1;
    f32[FDN_F32_WET] = wet;
    f32[FDN_F32_WET_TGT] = wet;
    f32[FDN_F32_WET_ALPHA] = 1.0;
    f32[FDN_F32_DAMP] = this.#fdnDampAlpha;
    for (let c = 0; c < 4; c++) f32[FDN_F32_FB4 + c] = this.#fdnFeedback;

    const forceTs = isHabitatAcousticsWasmDisabledForTest() || !fdn.usingWasm;
    for (let off = 0; off < n; off += HABITAT_ACOUSTICS_CHUNK_FRAMES) {
      const chunk = Math.min(HABITAT_ACOUSTICS_CHUNK_FRAMES, n - off);
      if (
        off === 0 &&
        chunk === HABITAT_ACOUSTICS_WORKLET_FRAMES &&
        inL.length === HABITAT_ACOUSTICS_WORKLET_FRAMES &&
        inR.length === HABITAT_ACOUSTICS_WORKLET_FRAMES
      ) {
        fdn.inL128.set(inL);
        fdn.inR128.set(inR);
      } else {
        for (let k = 0; k < chunk; k++) {
          fdn.inL[k] = inL[off + k] ?? 0;
          fdn.inR[k] = inR[off + k] ?? 0;
        }
      }
      if (forceTs) {
        runFdnSimdTs(fdn.i32, f32, fdn.inL, fdn.inR, fdn.outL, fdn.outR, chunk);
      } else {
        fdn.processBlock(chunk, false);
      }
      if (
        off === 0 &&
        chunk === HABITAT_ACOUSTICS_WORKLET_FRAMES &&
        outL.length === HABITAT_ACOUSTICS_WORKLET_FRAMES &&
        outR.length === HABITAT_ACOUSTICS_WORKLET_FRAMES
      ) {
        outL.set(fdn.outL128);
        outR.set(fdn.outR128);
      } else {
        for (let k = 0; k < chunk; k++) {
          outL[off + k] = fdn.outL[k] ?? 0;
          outR[off + k] = fdn.outR[k] ?? 0;
        }
      }
    }
  }

  /** Renders `frames` stereo samples of full biome micro-soundscape + cylinder acoustics (0 allocs). */
  processBlock(outL: Float32Array, outR: Float32Array, frames = outL.length): void {
    const n = Math.min(frames, outL.length, outR.length);
    if (n <= 0) return;

    const nsvf = this.#nsvf;
    const fdn = this.#fdn;
    const wet = this.#targetReverbWet();
    const useFdn = wet > 1e-5 && this.#fdnFeedback > 1e-5;
    const forceTs = isHabitatAcousticsWasmDisabledForTest() || !nsvf.usingWasm;

    for (let off = 0; off < n; off += HABITAT_ACOUSTICS_CHUNK_FRAMES) {
      const chunk = Math.min(HABITAT_ACOUSTICS_CHUNK_FRAMES, n - off);
      this.#syncTargets(chunk);
      this.#maybeTriggerChirp(chunk);

      nsvf.f32[NSVF_F32_KNEE] = useFdn ? 10.0 : SOFT_KNEE;
      nsvf.f32[NSVF_F32_CEIL] = PEAK_CEILING;
      nsvf.i32[NSVF_I32_MONO] = useFdn ? 0 : this.#params.mono ? 1 : 0;

      if (forceTs) {
        runNoiseSvfSimdTs(nsvf.i32, nsvf.u32, nsvf.f32, nsvf.outL, nsvf.outR, chunk);
      } else {
        nsvf.renderBlock(chunk);
      }

      if (useFdn) {
        fdn.i32[FDN_I32_MODE] = 1;
        fdn.i32[FDN_I32_MONO] = 0;
        fdn.i32[FDN_I32_HAS_RIGHT] = 1;
        fdn.f32[FDN_F32_WET] = wet;
        fdn.f32[FDN_F32_WET_TGT] = wet;
        fdn.f32[FDN_F32_WET_ALPHA] = 1.0;
        fdn.f32[FDN_F32_DAMP] = this.#fdnDampAlpha;
        for (let c = 0; c < 4; c++) fdn.f32[FDN_F32_FB4 + c] = this.#fdnFeedback;

        if (chunk === HABITAT_ACOUSTICS_WORKLET_FRAMES) {
          fdn.inL128.set(nsvf.outL128);
          fdn.inR128.set(nsvf.outR128);
        } else {
          for (let k = 0; k < chunk; k++) {
            fdn.inL[k] = nsvf.outL[k] ?? 0;
            fdn.inR[k] = nsvf.outR[k] ?? 0;
          }
        }
        if (forceTs || !fdn.usingWasm) {
          runFdnSimdTs(fdn.i32, fdn.f32, fdn.inL, fdn.inR, fdn.outL, fdn.outR, chunk);
        } else {
          fdn.processBlock(chunk, false);
        }

        const mono = this.#params.mono;
        let peak = this.#peakAbs;
        for (let k = 0; k < chunk; k++) {
          let l = softLimitKnee((nsvf.outL[k] ?? 0) + (fdn.outL[k] ?? 0), SOFT_KNEE, PEAK_CEILING);
          let r = softLimitKnee((nsvf.outR[k] ?? 0) + (fdn.outR[k] ?? 0), SOFT_KNEE, PEAK_CEILING);
          if (mono) {
            const m = 0.5 * (l + r);
            l = m;
            r = m;
          }
          l = flushDenormal(l);
          r = flushDenormal(r);
          outL[off + k] = l;
          outR[off + k] = r;
          peak = Math.max(peak, Math.abs(l), Math.abs(r));
        }
        this.#peakAbs = peak;
      } else {
        const peak = nsvf.f32[NSVF_F32_PEAK] ?? 0;
        if (peak > this.#peakAbs) this.#peakAbs = peak;
        if (
          off === 0 &&
          chunk === HABITAT_ACOUSTICS_WORKLET_FRAMES &&
          outL.length === HABITAT_ACOUSTICS_WORKLET_FRAMES &&
          outR.length === HABITAT_ACOUSTICS_WORKLET_FRAMES
        ) {
          outL.set(nsvf.outL128);
          outR.set(nsvf.outR128);
        } else {
          for (let k = 0; k < chunk; k++) {
            outL[off + k] = nsvf.outL[k] ?? 0;
            outR[off + k] = nsvf.outR[k] ?? 0;
          }
        }
      }
    }
  }

  #recomputeFdnCoeffs(): void {
    const rt60 = this.#profile.isEnclosedCylinder ? this.#profile.rt60S : 0;
    if (rt60 <= 0.05) {
      this.#fdnFeedback = 0;
      this.#fdnDampAlpha = 0.35;
      return;
    }
    const meanDelayS =
      (this.#fdnLens[0] + this.#fdnLens[1] + this.#fdnLens[2] + this.#fdnLens[3]) *
      0.25 *
      this.#invSr;
    this.#fdnFeedback = Math.min(0.95, 10 ** ((-3 * meanDelayS) / rt60));
    const fc = this.#profile.airAbsorptionHz;
    this.#fdnDampAlpha = clamp01(1 - Math.exp(-TWO_PI * fc * this.#invSr));
  }

  #targetAirScale(): number {
    if (this.#params.airDensity <= 0.01) return 0;
    return clamp01(
      airDensityScale(this.#params.airDensity, this.#params.heightM, this.#params.airThicknessM),
    );
  }

  #targetCanopyLevel(): number {
    const bCanopy = biomeWeights(this.#params.biome)[1];
    const lowAlt = 1 - smoothstep(15, 75, this.#params.aglM);
    return clamp01(this.#params.forestCanopy * bCanopy * lowAlt);
  }

  #targetCoastLevel(): number {
    const lowAlt = 1 - smoothstep(25, 140, this.#params.aglM);
    return clamp01(this.#params.coastProximity * lowAlt);
  }

  #targetWhistleLevel(): number {
    return smoothstep(600, 1_800, this.#params.aglM);
  }

  #targetChorusLevel(): number {
    const bChorus = biomeWeights(this.#params.biome)[2];
    const lowAlt = 1 - smoothstep(10, 55, this.#params.aglM);
    const rise = smoothstep(0.02, 0.14, this.#params.daylight);
    const fall = 1 - smoothstep(0.38, 0.62, this.#params.daylight);
    return clamp01(bChorus * lowAlt * rise * fall);
  }

  #targetReverbWet(): number {
    if (!this.#profile.isEnclosedCylinder || this.#profile.rt60S <= 0) return 0;
    return this.#profile.earlyReflectionGain * this.#targetAirScale();
  }
}
