// Pure-CPU, zero-allocation Habitat & Biome Micro-Soundscape DSP (`HabitatAcousticsEngine`).
// Synthesizes:
// 1. O'Neill Enclosed Cylinder vs Open Ringworld 4-channel Hadamard FDN early-reflection &
//    air-absorption tail (`ends === 'caps'` only; zero cost / zero wet energy on open rings & vacuum).
// 2. Ring-seeded biome micro-ambience: procedural birdsong chirps & canopy leaf rustle, dusk
//    cicada/cricket twilight chorus, high-altitude thin wind whistle (> 600 m AGL), and coastal
//    pebble roll / fine surf hiss — storm-ducked, WCAG/reducedMotion-friendly, soft-limited.
import { airDensityScale } from '../ambience/params.ts';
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

const TWO_PI = Math.PI * 2;
const DENORMAL_FLOOR = 1e-18;
const SOFT_KNEE = 0.68;
const PEAK_CEILING = 0.9;
const KNEE_RANGE = PEAK_CEILING - SOFT_KNEE;

// Mutually coprime base delay lengths at 48 kHz for the 4-channel Hadamard FDN (~11..27 ms).
const FDN_BASE_DELAYS_48K = [547, 739, 983, 1307] as const;

function sanitizeSample(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return x > -DENORMAL_FLOOR && x < DENORMAL_FLOOR ? 0 : x;
}

function softLimit(x: number): number {
  const s = sanitizeSample(x);
  const abs = s < 0 ? -s : s;
  if (abs <= SOFT_KNEE) return s;
  const excess = (abs - SOFT_KNEE) / KNEE_RANGE;
  const limited = SOFT_KNEE + KNEE_RANGE * (excess / (1 + excess));
  return s < 0 ? -limited : limited;
}

function clamp01(x: number): number {
  if (!Number.isFinite(x) || x <= 0) return 0;
  return Math.min(x, 1);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** Pre-allocated biome baseline multipliers [bird, canopy, chorus, coast] (zero per-quantum allocations). */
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

interface BirdChirpSlot {
  active: boolean;
  phase: number;
  progress: number;
  step: number;
  startHz: number;
  endHz: number;
  gainL: number;
  gainR: number;
}

export class HabitatAcousticsEngine {
  readonly #sr: number;
  readonly #invSr: number;
  readonly #smoothAlpha: number;

  #profile: HabitatAcousticProfile;
  #params: HabitatAcousticsParams;
  #rng: number;

  // Smoothed parameters.
  #sGain: number;
  #sAir: number;
  #sStormDuck: number;
  #sCanopy: number;
  #sCoast: number;
  #sHighWhistle: number;
  #sChorusEnv: number;
  #sReverbWet: number;

  // Micro-ambience filter & oscillator states.
  #pink0 = 0;
  #pink1 = 0;
  #pink2 = 0;
  #leafLpL = 0;
  #leafHpL = 0;
  #leafLpR = 0;
  #leafHpR = 0;
  #breezePhase = 0;

  #chorusPhaseA = 0;
  #chorusPhaseB = 0;
  #chorusPulsePhase = 0;

  #whistleZ1 = 0;
  #whistleZ2 = 0;
  #whistleDriftPhase = 0;

  #surfWavePhase = 0;
  #surfLp = 0;
  #surfHp = 0;
  #pebbleEnv = 0;
  #pebblePhase = 0;
  #pebbleFreq = 1800;

  // 2-slot pre-allocated procedural birdsong chirps (0 heap allocations).
  readonly #chirps: readonly [BirdChirpSlot, BirdChirpSlot] = [
    {
      active: false,
      phase: 0,
      progress: 0,
      step: 0,
      startHz: 2400,
      endHz: 3200,
      gainL: 0,
      gainR: 0,
    },
    {
      active: false,
      phase: 0,
      progress: 0,
      step: 0,
      startHz: 2800,
      endHz: 2100,
      gainL: 0,
      gainR: 0,
    },
  ];
  #nextChirpSamples: number;

  // 4-channel Hadamard FDN for enclosed O'Neill cylinder early reflections & tail.
  readonly #fdnLines: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  readonly #fdnLens: readonly [number, number, number, number];
  readonly #fdnIdx = new Int32Array(4);
  readonly #fdnLp = new Float32Array(4);
  #fdnFeedback = 0;
  #fdnDampAlpha = 0.25;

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
    this.#rng = this.#profile.seed === 0 ? 0x6d2b_79f5 : this.#profile.seed >>> 0;

    // Allocate sample-rate-scaled prime FDN delay buffers once in constructor.
    const srScale = this.#sr / 48_000;
    const l0 = Math.max(32, Math.round(FDN_BASE_DELAYS_48K[0] * srScale));
    const l1 = Math.max(41, Math.round(FDN_BASE_DELAYS_48K[1] * srScale));
    const l2 = Math.max(53, Math.round(FDN_BASE_DELAYS_48K[2] * srScale));
    const l3 = Math.max(67, Math.round(FDN_BASE_DELAYS_48K[3] * srScale));
    this.#fdnLens = [l0, l1, l2, l3];
    this.#fdnLines = [
      new Float32Array(l0),
      new Float32Array(l1),
      new Float32Array(l2),
      new Float32Array(l3),
    ];

    this.#recomputeFdnCoeffs();
    this.#sGain = this.#params.gain;
    this.#sAir = this.#targetAirScale();
    this.#sStormDuck = 1 - 0.85 * this.#params.stormIntensity;
    this.#sCanopy = this.#targetCanopyLevel();
    this.#sCoast = this.#targetCoastLevel();
    this.#sHighWhistle = this.#targetWhistleLevel();
    this.#sChorusEnv = this.#targetChorusLevel();
    this.#sReverbWet = this.#targetReverbWet();
    this.#nextChirpSamples = Math.floor(0.22 * this.#sr);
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
    return (this.#chirps[0].active ? 1 : 0) + (this.#chirps[1].active ? 1 : 0);
  }

  setParams(patch: Readonly<Partial<HabitatAcousticsParams>> | null | undefined): void {
    this.#params = sanitizeHabitatAcousticsParams(patch, this.#params);
  }

  setProfile(profile: Readonly<Partial<HabitatAcousticProfile>> | null | undefined): void {
    this.#profile = sanitizeHabitatProfile(profile, this.#profile);
    this.#recomputeFdnCoeffs();
    if (!this.#profile.isEnclosedCylinder || this.#profile.rt60S <= 0) {
      this.#clearFdn();
    }
  }

  setRing(ring: HabitatRingInput | null | undefined): HabitatAcousticProfile {
    const next = habitatProfileFromRing(ring);
    this.setProfile(next);
    return next;
  }

  reset(): void {
    this.#pink0 = 0;
    this.#pink1 = 0;
    this.#pink2 = 0;
    this.#leafLpL = 0;
    this.#leafHpL = 0;
    this.#leafLpR = 0;
    this.#leafHpR = 0;
    this.#whistleZ1 = 0;
    this.#whistleZ2 = 0;
    this.#surfLp = 0;
    this.#surfHp = 0;
    this.#pebbleEnv = 0;
    this.#chirps[0].active = false;
    this.#chirps[1].active = false;
    this.#clearFdn();
    this.#peakAbs = 0;
  }

  /**
   * Processes an external stereo input buffer through ONLY the O'Neill enclosed-cylinder
   * Schroeder/FDN reflection & air-absorption tail into `(outL, outR)` (wet tail only).
   * Outputs exact `0` on open rings (`ends !== 'caps'`) or vacuum (`airDensity <= 0.01`).
   */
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
      for (let i = 0; i < n; i++) {
        outL[i] = 0;
        outR[i] = 0;
      }
      return;
    }

    const fb = this.#fdnFeedback;
    const damp = this.#fdnDampAlpha;
    const d0 = this.#fdnLines[0];
    const d1 = this.#fdnLines[1];
    const d2 = this.#fdnLines[2];
    const d3 = this.#fdnLines[3];
    const l0 = this.#fdnLens[0];
    const l1 = this.#fdnLens[1];
    const l2 = this.#fdnLens[2];
    const l3 = this.#fdnLens[3];
    let i0 = this.#fdnIdx[0] ?? 0;
    let i1 = this.#fdnIdx[1] ?? 0;
    let i2 = this.#fdnIdx[2] ?? 0;
    let i3 = this.#fdnIdx[3] ?? 0;
    let lp0 = this.#fdnLp[0] ?? 0;
    let lp1 = this.#fdnLp[1] ?? 0;
    let lp2 = this.#fdnLp[2] ?? 0;
    let lp3 = this.#fdnLp[3] ?? 0;

    for (let i = 0; i < n; i++) {
      const xL = sanitizeSample(inL[i] ?? 0);
      const xR = sanitizeSample(inR[i] ?? 0);
      const y0 = d0[i0] ?? 0;
      const y1 = d1[i1] ?? 0;
      const y2 = d2[i2] ?? 0;
      const y3 = d3[i3] ?? 0;

      // One-pole air absorption per FDN delay line.
      lp0 += (y0 - lp0) * damp;
      lp1 += (y1 - lp1) * damp;
      lp2 += (y2 - lp2) * damp;
      lp3 += (y3 - lp3) * damp;

      // Orthogonal 4x4 Hadamard mixing matrix (factor 0.5 preserves energy cleanly).
      const h0 = 0.5 * (lp0 + lp1 + lp2 + lp3);
      const h1 = 0.5 * (lp0 - lp1 + lp2 - lp3);
      const h2 = 0.5 * (lp0 + lp1 - lp2 - lp3);
      const h3 = 0.5 * (lp0 - lp1 - lp2 + lp3);

      d0[i0] = sanitizeSample(xL * 0.5 + h0 * fb);
      d1[i1] = sanitizeSample(xR * 0.5 + h1 * fb);
      d2[i2] = sanitizeSample(xL * 0.35 + xR * 0.15 + h2 * fb);
      d3[i3] = sanitizeSample(xR * 0.35 + xL * 0.15 + h3 * fb);

      if (++i0 >= l0) i0 = 0;
      if (++i1 >= l1) i1 = 0;
      if (++i2 >= l2) i2 = 0;
      if (++i3 >= l3) i3 = 0;

      outL[i] = softLimit((lp0 + lp2) * 0.5 * wet);
      outR[i] = softLimit((lp1 + lp3) * 0.5 * wet);
    }

    this.#fdnIdx[0] = i0;
    this.#fdnIdx[1] = i1;
    this.#fdnIdx[2] = i2;
    this.#fdnIdx[3] = i3;
    this.#fdnLp[0] = sanitizeSample(lp0);
    this.#fdnLp[1] = sanitizeSample(lp1);
    this.#fdnLp[2] = sanitizeSample(lp2);
    this.#fdnLp[3] = sanitizeSample(lp3);
  }

  /** Renders `frames` stereo samples of full biome micro-soundscape + cylinder acoustics (0 allocs). */
  processBlock(outL: Float32Array, outR: Float32Array, frames = outL.length): void {
    const n = Math.min(frames, outL.length, outR.length);
    if (n <= 0) return;

    const alpha = this.#smoothAlpha;
    const invSr = this.#invSr;
    const p = this.#params;
    const prof = this.#profile;
    const weights = biomeWeights(p.biome);
    const bBird = weights[0];
    const bCoast = weights[3];

    const targetAir = this.#targetAirScale();
    const targetStormDuck = 1 - 0.85 * p.stormIntensity;
    const targetCanopy = this.#targetCanopyLevel();
    const targetCoast = this.#targetCoastLevel();
    const targetWhistle = this.#targetWhistleLevel();
    const targetChorus = this.#targetChorusLevel();
    const targetReverbWet = this.#targetReverbWet();
    const motionScale = p.reducedMotion ? 0.45 : 1.0;
    const mono = p.mono;

    // Birdsong density depends on daylight (>0.30), forest/meadow cover, low altitude, calm weather.
    const birdDay = smoothstep(0.28, 0.55, p.daylight);
    const birdAlt = 1 - smoothstep(250, 900, p.aglM);
    const birdActivity =
      bBird * birdDay * birdAlt * clamp01(p.forestCanopy * 0.75 + p.meadowOpenness * 0.65);

    const breezeInc = TWO_PI * (0.16 * motionScale) * invSr;
    const chorusIncA = TWO_PI * prof.chorusPitchHz * invSr;
    const chorusIncB = TWO_PI * prof.chorusPitchHz * 1.118 * invSr;
    const chorusPulseInc = TWO_PI * (p.reducedMotion ? 2.2 : 4.6) * invSr;
    const whistleDriftInc = TWO_PI * (0.11 * motionScale) * invSr;
    const surfWaveInc = TWO_PI * (p.reducedMotion ? 0.07 : 0.14) * invSr;
    const pebbleDecay = Math.exp(-1 / (0.018 * this.#sr));
    const whistleFreqBase = 680 + Math.min(500, Math.max(0, p.aglM - 600) * 0.16);

    let rng = this.#rng;
    let pink0 = this.#pink0;
    let pink1 = this.#pink1;
    let pink2 = this.#pink2;
    let leafLpL = this.#leafLpL;
    let leafHpL = this.#leafHpL;
    let leafLpR = this.#leafLpR;
    let leafHpR = this.#leafHpR;
    let breezePhase = this.#breezePhase;
    let chorusPhaseA = this.#chorusPhaseA;
    let chorusPhaseB = this.#chorusPhaseB;
    let chorusPulsePhase = this.#chorusPulsePhase;
    let whistleZ1 = this.#whistleZ1;
    let whistleZ2 = this.#whistleZ2;
    let whistleDriftPhase = this.#whistleDriftPhase;
    let surfWavePhase = this.#surfWavePhase;
    let surfLp = this.#surfLp;
    let surfHp = this.#surfHp;
    let pebbleEnv = this.#pebbleEnv;
    let pebblePhase = this.#pebblePhase;
    let pebbleFreq = this.#pebbleFreq;
    let nextChirpSamples = this.#nextChirpSamples;

    let sGain = this.#sGain;
    let sAir = this.#sAir;
    let sStormDuck = this.#sStormDuck;
    let sCanopy = this.#sCanopy;
    let sCoast = this.#sCoast;
    let sHighWhistle = this.#sHighWhistle;
    let sChorusEnv = this.#sChorusEnv;
    let sReverbWet = this.#sReverbWet;

    const c0 = this.#chirps[0];
    const c1 = this.#chirps[1];
    const useFdn = (targetReverbWet > 1e-5 || sReverbWet > 1e-5) && this.#fdnFeedback > 1e-5;
    const fb = this.#fdnFeedback;
    const damp = this.#fdnDampAlpha;
    const d0 = this.#fdnLines[0];
    const d1 = this.#fdnLines[1];
    const d2 = this.#fdnLines[2];
    const d3 = this.#fdnLines[3];
    const l0 = this.#fdnLens[0];
    const l1 = this.#fdnLens[1];
    const l2 = this.#fdnLens[2];
    const l3 = this.#fdnLens[3];
    let i0 = this.#fdnIdx[0] ?? 0;
    let i1 = this.#fdnIdx[1] ?? 0;
    let i2 = this.#fdnIdx[2] ?? 0;
    let i3 = this.#fdnIdx[3] ?? 0;
    let lp0 = this.#fdnLp[0] ?? 0;
    let lp1 = this.#fdnLp[1] ?? 0;
    let lp2 = this.#fdnLp[2] ?? 0;
    let lp3 = this.#fdnLp[3] ?? 0;

    let blockPeak = 0;

    for (let i = 0; i < n; i++) {
      sGain += (p.gain - sGain) * alpha;
      sAir += (targetAir - sAir) * alpha;
      sStormDuck += (targetStormDuck - sStormDuck) * alpha;
      sCanopy += (targetCanopy - sCanopy) * alpha;
      sCoast += (targetCoast - sCoast) * alpha;
      sHighWhistle += (targetWhistle - sHighWhistle) * alpha;
      sChorusEnv += (targetChorus - sChorusEnv) * alpha;
      sReverbWet += (targetReverbWet - sReverbWet) * alpha;

      // Fast xorshift32 white noise in [-1, 1].
      rng ^= rng << 13;
      rng ^= rng >>> 17;
      rng ^= rng << 5;
      const white = (rng >>> 0) * 4.656612873077393e-10 * 2 - 1;

      // 3-pole pink noise base.
      pink0 = 0.996 * pink0 + white * 0.03;
      pink1 = 0.982 * pink1 + white * 0.035;
      pink2 = 0.945 * pink2 + white * 0.05;
      const pink = (pink0 + pink1 + pink2 + white * 0.02) * 0.5;

      // 1. Canopy leaf rustle (stereo bandpassed breeze shimmer).
      breezePhase += breezeInc;
      if (breezePhase >= TWO_PI) breezePhase -= TWO_PI;
      const breeze = 0.55 + 0.45 * Math.sin(breezePhase);
      leafLpL += (pink - leafLpL) * 0.16;
      leafHpL += (leafLpL - leafHpL) * 0.035;
      leafLpR += (pink * 0.78 + white * 0.06 - leafLpR) * 0.15;
      leafHpR += (leafLpR - leafHpR) * 0.038;
      const leafAmp = sCanopy * breeze * sStormDuck * 0.24;
      let mixL = (leafLpL - leafHpL) * leafAmp;
      let mixR = (leafLpR - leafHpR) * leafAmp;

      // 2. Ring-seeded procedural birdsong chirps (2 pre-allocated syrinx slots).
      if (birdActivity > 0.04 && sAir > 0.02) {
        nextChirpSamples--;
        if (nextChirpSamples <= 0) {
          const targetSlot = !c0.active ? c0 : !c1.active ? c1 : null;
          if (targetSlot) {
            rng ^= rng << 13;
            rng ^= rng >>> 17;
            rng ^= rng << 5;
            const r1 = (rng >>> 0) * 2.3283064365386963e-10;
            rng ^= rng << 13;
            rng ^= rng >>> 17;
            rng ^= rng << 5;
            const r2 = (rng >>> 0) * 2.3283064365386963e-10;
            const durS = 0.09 + r1 * 0.16;
            const baseHz = (1_950 + r2 * 1_650) * prof.birdPitchScale;
            const up = (rng & 1) === 0;
            targetSlot.active = true;
            targetSlot.phase = 0;
            targetSlot.progress = 0;
            targetSlot.step = 1 / (durS * this.#sr);
            targetSlot.startHz = up ? baseHz * 0.84 : baseHz * 1.18;
            targetSlot.endHz = up ? baseHz * 1.24 : baseHz * 0.76;
            const pan = (r1 * 2 - 1) * (p.reducedMotion ? 0.35 : 0.8);
            const ang = (pan + 1) * (Math.PI * 0.25);
            const vel = (0.045 + r2 * 0.055) * birdActivity;
            targetSlot.gainL = vel * Math.cos(ang);
            targetSlot.gainR = vel * Math.sin(ang);
          }
          // Deterministic inter-chirp spacing (0.35..1.6 s scaled by activity).
          const uWait = ((rng >>> 8) & 0xffff) / 65535;
          const waitS = (0.35 + uWait * 1.25) / Math.max(0.35, birdActivity);
          nextChirpSamples = Math.max(256, Math.floor(waitS * this.#sr));
        }
      }
      if (c0.active) {
        const env = Math.sin(c0.progress * Math.PI);
        const hz = c0.startHz + (c0.endHz - c0.startHz) * c0.progress;
        c0.phase += TWO_PI * hz * invSr;
        if (c0.phase >= TWO_PI) c0.phase -= TWO_PI;
        const s = Math.sin(c0.phase) * env * env * sStormDuck;
        mixL += s * c0.gainL;
        mixR += s * c0.gainR;
        c0.progress += c0.step;
        if (c0.progress >= 1) c0.active = false;
      }
      if (c1.active) {
        const env = Math.sin(c1.progress * Math.PI);
        const hz = c1.startHz + (c1.endHz - c1.startHz) * c1.progress;
        c1.phase += TWO_PI * hz * invSr;
        if (c1.phase >= TWO_PI) c1.phase -= TWO_PI;
        const s = Math.sin(c1.phase) * env * env * sStormDuck;
        mixL += s * c1.gainL;
        mixR += s * c1.gainR;
        c1.progress += c1.step;
        if (c1.progress >= 1) c1.active = false;
      }

      // 3. Twilight cicada / cricket dusk chorus.
      if (sChorusEnv > 1e-4) {
        chorusPhaseA += chorusIncA;
        if (chorusPhaseA >= TWO_PI) chorusPhaseA -= TWO_PI;
        chorusPhaseB += chorusIncB;
        if (chorusPhaseB >= TWO_PI) chorusPhaseB -= TWO_PI;
        chorusPulsePhase += chorusPulseInc;
        if (chorusPulsePhase >= TWO_PI) chorusPulsePhase -= TWO_PI;
        const pulse = 0.5 + 0.5 * Math.sin(chorusPulsePhase);
        const strid = (Math.sin(chorusPhaseA) * 0.6 + Math.sin(chorusPhaseB) * 0.4) * pulse * pulse;
        const cAmp = sChorusEnv * sStormDuck * 0.055;
        mixL += strid * cAmp;
        mixR += strid * cAmp * 0.88;
      }

      // 4. High-altitude thin wind whistle (engages smoothly above 600 m AGL).
      if (sHighWhistle > 1e-4) {
        whistleDriftPhase += whistleDriftInc;
        if (whistleDriftPhase >= TWO_PI) whistleDriftPhase -= TWO_PI;
        const wFreq = whistleFreqBase * (1 + 0.08 * Math.sin(whistleDriftPhase));
        const r = 0.992;
        const cosW = Math.cos(TWO_PI * wFreq * invSr);
        const y = white * 0.015 + 2 * r * cosW * whistleZ1 - r * r * whistleZ2;
        whistleZ2 = whistleZ1;
        whistleZ1 = sanitizeSample(y);
        const wAmp = sHighWhistle * 0.24;
        mixL += whistleZ1 * wAmp;
        mixR += whistleZ1 * wAmp * 0.94;
      }

      // 5. Shoreline pebble roll & fine surf hiss.
      if (sCoast > 1e-4) {
        surfWavePhase += surfWaveInc;
        if (surfWavePhase >= TWO_PI) surfWavePhase -= TWO_PI;
        const wave = 0.45 + 0.55 * Math.sin(surfWavePhase);
        surfLp += (white * 0.5 - surfLp) * (0.06 + 0.14 * wave);
        surfHp += (surfLp - surfHp) * 0.02;
        const surfSig = (surfLp - surfHp) * wave * sCoast * (0.3 + 0.7 * bCoast) * 0.26;
        // Sparse pebble-roll click on receding trough.
        if (wave < 0.35 && pebbleEnv < 0.01 && (rng & 0x3ff) === 0) {
          pebbleEnv = 0.12 * sCoast;
          pebbleFreq = 1_100 + ((rng >>> 10) & 0x3ff) * 1.4;
        }
        let pebbleSig = 0;
        if (pebbleEnv > 1e-4) {
          pebblePhase += TWO_PI * pebbleFreq * invSr;
          if (pebblePhase >= TWO_PI) pebblePhase -= TWO_PI;
          pebbleSig = Math.sin(pebblePhase) * pebbleEnv;
          pebbleEnv *= pebbleDecay;
        }
        mixL += surfSig + pebbleSig * 0.8;
        mixR += surfSig * 0.92 + pebbleSig * 0.6;
      }

      // Apply physical atmosphere attenuation (`airDensity = 0` -> complete silence).
      let l = mixL * sAir;
      let r = mixR * sAir;

      // 6. O'Neill enclosed cylinder Schroeder/FDN reflection shimmer (strictly disabled on open rings).
      if (useFdn) {
        const y0 = d0[i0] ?? 0;
        const y1 = d1[i1] ?? 0;
        const y2 = d2[i2] ?? 0;
        const y3 = d3[i3] ?? 0;

        lp0 += (y0 - lp0) * damp;
        lp1 += (y1 - lp1) * damp;
        lp2 += (y2 - lp2) * damp;
        lp3 += (y3 - lp3) * damp;

        const h0 = 0.5 * (lp0 + lp1 + lp2 + lp3);
        const h1 = 0.5 * (lp0 - lp1 + lp2 - lp3);
        const h2 = 0.5 * (lp0 + lp1 - lp2 - lp3);
        const h3 = 0.5 * (lp0 - lp1 - lp2 + lp3);

        d0[i0] = sanitizeSample(l * 0.45 + h0 * fb);
        d1[i1] = sanitizeSample(r * 0.45 + h1 * fb);
        d2[i2] = sanitizeSample(l * 0.3 + r * 0.15 + h2 * fb);
        d3[i3] = sanitizeSample(r * 0.3 + l * 0.15 + h3 * fb);

        if (++i0 >= l0) i0 = 0;
        if (++i1 >= l1) i1 = 0;
        if (++i2 >= l2) i2 = 0;
        if (++i3 >= l3) i3 = 0;

        l += (lp0 + lp2) * 0.5 * sReverbWet;
        r += (lp1 + lp3) * 0.5 * sReverbWet;
      }

      l *= sGain;
      r *= sGain;
      if (mono) {
        const m = 0.5 * (l + r);
        l = m;
        r = m;
      }
      l = softLimit(l);
      r = softLimit(r);
      outL[i] = l;
      outR[i] = r;

      const aL = l < 0 ? -l : l;
      const aR = r < 0 ? -r : r;
      if (aL > blockPeak) blockPeak = aL;
      if (aR > blockPeak) blockPeak = aR;
    }

    this.#rng = rng === 0 ? 0x6d2b_79f5 : rng >>> 0;
    this.#pink0 = sanitizeSample(pink0);
    this.#pink1 = sanitizeSample(pink1);
    this.#pink2 = sanitizeSample(pink2);
    this.#leafLpL = sanitizeSample(leafLpL);
    this.#leafHpL = sanitizeSample(leafHpL);
    this.#leafLpR = sanitizeSample(leafLpR);
    this.#leafHpR = sanitizeSample(leafHpR);
    this.#breezePhase = breezePhase;
    this.#chorusPhaseA = chorusPhaseA;
    this.#chorusPhaseB = chorusPhaseB;
    this.#chorusPulsePhase = chorusPulsePhase;
    this.#whistleZ1 = sanitizeSample(whistleZ1);
    this.#whistleZ2 = sanitizeSample(whistleZ2);
    this.#whistleDriftPhase = whistleDriftPhase;
    this.#surfWavePhase = surfWavePhase;
    this.#surfLp = sanitizeSample(surfLp);
    this.#surfHp = sanitizeSample(surfHp);
    this.#pebbleEnv = sanitizeSample(pebbleEnv);
    this.#pebblePhase = pebblePhase;
    this.#pebbleFreq = pebbleFreq;
    this.#nextChirpSamples = nextChirpSamples;
    this.#sGain = sGain;
    this.#sAir = sAir;
    this.#sStormDuck = sStormDuck;
    this.#sCanopy = sCanopy;
    this.#sCoast = sCoast;
    this.#sHighWhistle = sHighWhistle;
    this.#sChorusEnv = sChorusEnv;
    this.#sReverbWet = sReverbWet;
    this.#fdnIdx[0] = i0;
    this.#fdnIdx[1] = i1;
    this.#fdnIdx[2] = i2;
    this.#fdnIdx[3] = i3;
    this.#fdnLp[0] = sanitizeSample(lp0);
    this.#fdnLp[1] = sanitizeSample(lp1);
    this.#fdnLp[2] = sanitizeSample(lp2);
    this.#fdnLp[3] = sanitizeSample(lp3);
    if (blockPeak > this.#peakAbs) this.#peakAbs = blockPeak;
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
    // Standard Schroeder/FDN RT60 formula: g = 10^(-3 * T_mean / RT60), capped strictly < 0.96.
    this.#fdnFeedback = Math.min(0.95, 10 ** ((-3 * meanDelayS) / rt60));
    const fc = this.#profile.airAbsorptionHz;
    this.#fdnDampAlpha = clamp01(1 - Math.exp(-TWO_PI * fc * this.#invSr));
  }

  #clearFdn(): void {
    for (const line of this.#fdnLines) line.fill(0);
    this.#fdnLp.fill(0);
    this.#fdnIdx.fill(0);
  }

  #targetAirScale(): number {
    if (this.#params.airDensity <= 0.01) return 0;
    return clamp01(
      airDensityScale(this.#params.airDensity, this.#params.heightM, this.#params.airThicknessM),
    );
  }

  #targetCanopyLevel(): number {
    const bCanopy = biomeWeights(this.#params.biome)[1];
    const lowAlt = 1 - smoothstep(180, 700, this.#params.aglM);
    return clamp01(this.#params.forestCanopy * bCanopy * lowAlt);
  }

  #targetCoastLevel(): number {
    const lowAlt = 1 - smoothstep(120, 500, this.#params.aglM);
    return clamp01(this.#params.coastProximity * lowAlt);
  }

  #targetWhistleLevel(): number {
    // Engages strictly above 600 m AGL, peaks in high flight (1.2..4 km), fades naturally in vacuum.
    return smoothstep(600, 1_800, this.#params.aglM);
  }

  #targetChorusLevel(): number {
    const bChorus = biomeWeights(this.#params.biome)[2];
    const lowAlt = 1 - smoothstep(220, 800, this.#params.aglM);
    // Peaks during twilight (daylight 0.06..0.48), silent at harsh noon (> 0.62) and deep blackout (< 0.02).
    const rise = smoothstep(0.02, 0.14, this.#params.daylight);
    const fall = 1 - smoothstep(0.38, 0.62, this.#params.daylight);
    return clamp01(bChorus * lowAlt * rise * fall);
  }

  #targetReverbWet(): number {
    if (!this.#profile.isEnclosedCylinder || this.#profile.rt60S <= 0) return 0;
    return this.#profile.earlyReflectionGain * this.#targetAirScale();
  }
}
