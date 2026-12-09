// Zero-allocation 4-slot procedural material-aware footstep & ground-impact synthesizer
// (`docs/design/25-audio.md` #2, `#1172`). Pure TypeScript with zero Web Audio globals.
import { airDensityScale, ringSeedToAudioSeed } from '../ambience/params.ts';
import {
  clampFinite,
  flushDenormal,
  safeSampleRate,
  TptSvf,
  TWO_PI,
  writeConstantPowerPan,
  XorShift32,
} from '../soundscape/dsp.ts';
import {
  DEFAULT_FOOTSTEP_PARAMS,
  emptyFootstepParams,
  type FootstepKind,
  type FootstepMaterial,
  type FootstepParams,
  resolveFootstepMaterialId,
  sanitizeFootstepParams,
} from './types.ts';

const VOICE_SLOTS = 4;
const PEAK_CEILING = 0.85;
const GAIN_SMOOTH_S = 0.015;

interface MaterialProfile {
  readonly thumpHz: number;
  readonly thumpMix: number;
  readonly thumpDurS: number;
  readonly noiseHz: number;
  readonly noiseQ: number;
  readonly noiseMix: number;
  readonly noiseDurS: number;
  readonly mode1Hz: number;
  readonly mode2Hz: number;
  readonly modeMix: number;
  readonly modeDurS: number;
  /** Number of granular crunch pulses (sand/snow) or 0 for smooth decay. */
  readonly grainPulses: number;
  /** Rising pitch chirp factor for shallow water bubble splashes (0 = disabled). */
  readonly bubbleChirp: number;
}

const DEFAULT_PROFILE: MaterialProfile = {
  thumpHz: 95,
  thumpMix: 0.42,
  thumpDurS: 0.032,
  noiseHz: 2100,
  noiseQ: 1.3,
  noiseMix: 0.58,
  noiseDurS: 0.055,
  mode1Hz: 0,
  mode2Hz: 0,
  modeMix: 0,
  modeDurS: 0.03,
  grainPulses: 0,
  bubbleChirp: 0,
};

const MATERIAL_PROFILES: readonly MaterialProfile[] = [
  // 0: grass — soft low heel thump + brief organic blade rustle
  DEFAULT_PROFILE,
  // 1: sand — dull low press + multi-grain granular crunch
  {
    thumpHz: 78,
    thumpMix: 0.28,
    thumpDurS: 0.03,
    noiseHz: 3250,
    noiseQ: 1.5,
    noiseMix: 0.72,
    noiseDurS: 0.088,
    mode1Hz: 0,
    mode2Hz: 0,
    modeMix: 0,
    modeDurS: 0.02,
    grainPulses: 5,
    bubbleChirp: 0,
  },
  // 2: rock — dry hard heel tap + crisp mineral click
  {
    thumpHz: 165,
    thumpMix: 0.55,
    thumpDurS: 0.024,
    noiseHz: 2650,
    noiseQ: 1.8,
    noiseMix: 0.48,
    noiseDurS: 0.028,
    mode1Hz: 980,
    mode2Hz: 2240,
    modeMix: 0.24,
    modeDurS: 0.022,
    grainPulses: 0,
    bubbleChirp: 0,
  },
  // 3: snow — resonant compressed squeak + crisp high crunch
  {
    thumpHz: 110,
    thumpMix: 0.24,
    thumpDurS: 0.036,
    noiseHz: 3900,
    noiseQ: 1.4,
    noiseMix: 0.68,
    noiseDurS: 0.095,
    mode1Hz: 1120,
    mode2Hz: 1640,
    modeMix: 0.3,
    modeDurS: 0.052,
    grainPulses: 4,
    bubbleChirp: 0,
  },
  // 4: water — shallow splash thump + wideband spray + bubble pitch chirp
  {
    thumpHz: 138,
    thumpMix: 0.34,
    thumpDurS: 0.045,
    noiseHz: 1650,
    noiseQ: 0.75,
    noiseMix: 0.76,
    noiseDurS: 0.155,
    mode1Hz: 720,
    mode2Hz: 1280,
    modeMix: 0.34,
    modeDurS: 0.068,
    grainPulses: 0,
    bubbleChirp: 1,
  },
  // 5: foundation (scrith) — clean taut ceramic/alloy tap with crisp damped modes
  {
    thumpHz: 220,
    thumpMix: 0.45,
    thumpDurS: 0.028,
    noiseHz: 2850,
    noiseQ: 2.2,
    noiseMix: 0.26,
    noiseDurS: 0.024,
    mode1Hz: 1180,
    mode2Hz: 2740,
    modeMix: 0.56,
    modeDurS: 0.068,
    grainPulses: 0,
    bubbleChirp: 0,
  },
  // 6: metal (builder ruins/craft) — resonant inharmonic metallic ring
  {
    thumpHz: 195,
    thumpMix: 0.36,
    thumpDurS: 0.032,
    noiseHz: 3100,
    noiseQ: 2.4,
    noiseMix: 0.22,
    noiseDurS: 0.026,
    mode1Hz: 460,
    mode2Hz: 1315,
    modeMix: 0.74,
    modeDurS: 0.125,
    grainPulses: 0,
    bubbleChirp: 0,
  },
];

function softLimit(raw: number): number {
  if (raw === 0) return 0;
  const abs = raw < 0 ? -raw : raw;
  const limited = (PEAK_CEILING * raw) / (PEAK_CEILING + abs);
  const flushed = flushDenormal(limited);
  return flushed === 0 ? 0 : flushed;
}

/**
 * Allocation-free 4-slot polyphonic procedural footstep & landing impact synthesizer.
 */
export class FootstepVoice {
  readonly sampleRate: number;
  readonly seed: number;
  frames = 0;

  readonly #sanitized: FootstepParams = emptyFootstepParams();
  readonly #rng: XorShift32;
  readonly #noiseRng: XorShift32;
  readonly #panScratch = new Float32Array(2);
  readonly #gainAlpha: number;

  // Pre-allocated 4-slot polyphonic pool.
  readonly #active = new Uint8Array(VOICE_SLOTS);
  readonly #matId = new Uint8Array(VOICE_SLOTS);
  readonly #age = new Int32Array(VOICE_SLOTS);
  readonly #attackSamples = new Int32Array(VOICE_SLOTS);
  readonly #thumpPhase = new Float64Array(VOICE_SLOTS);
  readonly #thumpHz = new Float64Array(VOICE_SLOTS);
  readonly #thumpEnv = new Float64Array(VOICE_SLOTS);
  readonly #thumpDecay = new Float64Array(VOICE_SLOTS);
  readonly #noiseEnv = new Float64Array(VOICE_SLOTS);
  readonly #noiseDecay = new Float64Array(VOICE_SLOTS);
  readonly #noisePulseRate = new Float32Array(VOICE_SLOTS);
  readonly #mode1Phase = new Float64Array(VOICE_SLOTS);
  readonly #mode2Phase = new Float64Array(VOICE_SLOTS);
  readonly #mode1Hz = new Float64Array(VOICE_SLOTS);
  readonly #mode2Hz = new Float64Array(VOICE_SLOTS);
  readonly #modeEnv = new Float64Array(VOICE_SLOTS);
  readonly #modeDecay = new Float64Array(VOICE_SLOTS);
  readonly #bubbleChirp = new Uint8Array(VOICE_SLOTS);
  readonly #panL = new Float32Array(VOICE_SLOTS);
  readonly #panR = new Float32Array(VOICE_SLOTS);
  readonly #svf: readonly TptSvf[];

  #currentGain: number;
  #activeVoices = 0;
  #totalTriggered = 0;

  constructor(
    sampleRate: number,
    seed: bigint | number = 0x9e37_79b9,
    initialParams: Readonly<Partial<FootstepParams>> = DEFAULT_FOOTSTEP_PARAMS,
  ) {
    const sr = safeSampleRate(sampleRate);
    this.sampleRate = sr;
    const s = ringSeedToAudioSeed(seed);
    this.seed = s;
    sanitizeFootstepParams(initialParams, this.#sanitized);
    this.#rng = new XorShift32(s ^ 0x243f_6a88);
    this.#noiseRng = new XorShift32(s ^ 0x85a3_08d3);
    this.#gainAlpha = 1 - Math.exp(-1 / (GAIN_SMOOTH_S * sr));
    const initAir = Math.min(
      1.25,
      airDensityScale(
        this.#sanitized.airDensity,
        this.#sanitized.heightM,
        this.#sanitized.airThicknessM,
      ),
    );
    this.#currentGain = initAir * this.#sanitized.gain;
    this.#svf = [new TptSvf(), new TptSvf(), new TptSvf(), new TptSvf()];
  }

  get activeVoices(): number {
    return this.#activeVoices;
  }

  get totalTriggered(): number {
    return this.#totalTriggered;
  }

  /**
   * Triggers a single material-aware footstep or landing impact with zero heap allocations.
   */
  trigger(
    material: FootstepMaterial,
    kind: FootstepKind = 'step',
    intensity = 0.65,
    pan = 0,
  ): void {
    const matId = resolveFootstepMaterialId(material);
    const prof = MATERIAL_PROFILES[matId] ?? DEFAULT_PROFILE;
    const safeInt = clampFinite(intensity, 0.1, 1, 0.65);
    const isLand = kind === 'land';
    const safePan = isLand ? 0 : clampFinite(pan, -1, 1, 0);

    // Find a free slot or steal the quietest active slot.
    let slot = -1;
    let quietest = 0;
    let quietVal = 1e9;
    for (let i = 0; i < VOICE_SLOTS; i++) {
      if (this.#active[i] === 0) {
        slot = i;
        break;
      }
      const energy = (this.#thumpEnv[i] ?? 0) + (this.#noiseEnv[i] ?? 0) + (this.#modeEnv[i] ?? 0);
      if (energy < quietVal) {
        quietVal = energy;
        quietest = i;
      }
    }
    if (slot < 0) slot = quietest;

    // Subtle per-step deterministic pitch & brightness jitter (±9%) to prevent robotic repetition.
    const pitchJitter = 0.91 + 0.18 * this.#rng.nextUnit();
    const brightJitter = 0.88 + 0.24 * this.#rng.nextUnit();
    const landBodyBoost = isLand ? 1.45 : 1.0;
    const landDurScale = isLand ? 1.25 : 1.0;
    const sr = this.sampleRate;

    this.#active[slot] = 1;
    this.#matId[slot] = matId;
    this.#age[slot] = 0;
    this.#attackSamples[slot] = Math.max(8, Math.round((isLand ? 0.0025 : 0.0035) * sr));
    this.#thumpPhase[slot] = 0;
    this.#thumpHz[slot] = prof.thumpHz * pitchJitter * (isLand ? 0.84 : 1);
    this.#thumpEnv[slot] = prof.thumpMix * safeInt * landBodyBoost * 0.62;
    this.#thumpDecay[slot] = Math.exp(-5.0 / (prof.thumpDurS * landDurScale * sr));

    this.#noiseEnv[slot] = prof.noiseMix * safeInt * (isLand ? 1.2 : 1) * 0.72;
    this.#noiseDecay[slot] = Math.exp(-5.0 / (prof.noiseDurS * landDurScale * sr));
    this.#noisePulseRate[slot] =
      prof.grainPulses > 0 ? (TWO_PI * prof.grainPulses) / (prof.noiseDurS * landDurScale * sr) : 0;

    this.#mode1Phase[slot] = 0;
    this.#mode2Phase[slot] = 0;
    this.#mode1Hz[slot] = prof.mode1Hz * pitchJitter;
    this.#mode2Hz[slot] = prof.mode2Hz * pitchJitter;
    this.#modeEnv[slot] = prof.modeMix * safeInt * 0.48;
    this.#modeDecay[slot] = Math.exp(-5.0 / (prof.modeDurS * landDurScale * sr));
    this.#bubbleChirp[slot] = prof.bubbleChirp;

    writeConstantPowerPan(safePan, false, this.#panScratch, 0);
    this.#panL[slot] = this.#panScratch[0] ?? Math.SQRT1_2;
    this.#panR[slot] = this.#panScratch[1] ?? Math.SQRT1_2;

    const filter = this.#svf[slot];
    if (filter) {
      filter.reset();
      filter.set(prof.noiseHz * brightJitter, prof.noiseQ, sr);
    }

    this.#totalTriggered++;
    this.#activeVoices = Math.min(VOICE_SLOTS, this.#activeVoices + 1);
  }

  /** Clears all active voices immediately. */
  reset(): void {
    this.#active.fill(0);
    this.#activeVoices = 0;
    for (let i = 0; i < VOICE_SLOTS; i++) {
      this.#svf[i]?.reset();
    }
  }

  /**
   * Renders `n` stereo/mono frames into `left` (and `right` when non-null) with zero heap
   * allocations, exact `0` idle/vacuum silence, and soft-limited output in `[-0.85, 0.85]`.
   */
  render(
    left: Float32Array,
    right: Float32Array | null,
    n: number,
    params: Readonly<Partial<FootstepParams>> = DEFAULT_FOOTSTEP_PARAMS,
  ): void {
    if (!Number.isFinite(n) || n <= 0) return;
    const count = Math.min(Math.floor(n), left.length, right ? right.length : left.length);
    if (count <= 0) return;

    const p = sanitizeFootstepParams(params, this.#sanitized);
    const airScale = Math.min(1.25, airDensityScale(p.airDensity, p.heightM, p.airThicknessM));
    const targetGain = airScale * p.gain;

    // Fast exact-silence path when completely idle or in vacuum/muted.
    if (
      this.#activeVoices === 0 ||
      airScale <= 0 ||
      (targetGain <= 0 && this.#currentGain <= 1e-6)
    ) {
      if (airScale <= 0 || targetGain <= 0) {
        this.#currentGain = 0;
        if (this.#activeVoices > 0) this.reset();
      }
      for (let i = 0; i < count; i++) {
        left[i] = 0;
        if (right) right[i] = 0;
      }
      this.frames += count;
      return;
    }

    const sr = this.sampleRate;
    const twoPiOverSr = TWO_PI / sr;
    const nyquistSafe = sr * 0.44;
    const alpha = this.#gainAlpha;
    const hasRight = right !== null;
    const mono = p.mono || !hasRight;
    let g = this.#currentGain;

    for (let i = 0; i < count; i++) {
      g += (targetGain - g) * alpha;
      let sumL = 0;
      let sumR = 0;
      let alive = 0;

      for (let v = 0; v < VOICE_SLOTS; v++) {
        if (this.#active[v] === 0) continue;
        const tEnv = this.#thumpEnv[v] ?? 0;
        const nEnv = this.#noiseEnv[v] ?? 0;
        const mEnv = this.#modeEnv[v] ?? 0;
        if (tEnv < 1e-5 && nEnv < 1e-5 && mEnv < 1e-5) {
          this.#active[v] = 0;
          this.#svf[v]?.reset();
          continue;
        }
        alive++;

        const age = this.#age[v] ?? 0;
        const atkLen = this.#attackSamples[v] ?? 16;
        const atk = age < atkLen ? 0.5 - 0.5 * Math.cos((Math.PI * age) / atkLen) : 1;
        this.#age[v] = age + 1;

        let sample = 0;

        // 1. Low-frequency impact thump (pitch-dropping slightly for physical weight).
        if (tEnv >= 1e-5) {
          const fThump = Math.min(nyquistSafe, this.#thumpHz[v] ?? 100);
          let pT = (this.#thumpPhase[v] ?? 0) + fThump * twoPiOverSr;
          if (pT >= TWO_PI) pT -= TWO_PI;
          this.#thumpPhase[v] = pT;
          this.#thumpHz[v] = Math.max(45, fThump * 0.9994);
          sample += Math.sin(pT) * tEnv;
          this.#thumpEnv[v] = tEnv * (this.#thumpDecay[v] ?? 0.99);
        }

        // 2. Band-shaped surface texture noise (with granular crunch modulation for sand/snow).
        if (nEnv >= 1e-5) {
          const filter = this.#svf[v];
          const nRaw = filter ? filter.stepBand(this.#noiseRng.next()) : 0;
          const pulseRate = this.#noisePulseRate[v] ?? 0;
          const grainMod = pulseRate > 0 ? 0.45 + 0.55 * Math.abs(Math.sin(age * pulseRate)) : 1;
          sample += nRaw * nEnv * grainMod;
          this.#noiseEnv[v] = nEnv * (this.#noiseDecay[v] ?? 0.99);
        }

        // 3. Modal stone/scrith/metal resonances or rising water-bubble chirp.
        if (mEnv >= 1e-5) {
          const f1 = Math.min(nyquistSafe, this.#mode1Hz[v] ?? 0);
          const f2 = Math.min(nyquistSafe, this.#mode2Hz[v] ?? 0);
          if (f1 > 0) {
            let p1 = (this.#mode1Phase[v] ?? 0) + f1 * twoPiOverSr;
            if (p1 >= TWO_PI) p1 -= TWO_PI;
            this.#mode1Phase[v] = p1;
            let p2 = (this.#mode2Phase[v] ?? 0) + f2 * twoPiOverSr;
            if (p2 >= TWO_PI) p2 -= TWO_PI;
            this.#mode2Phase[v] = p2;
            if (this.#bubbleChirp[v] === 1) {
              this.#mode1Hz[v] = Math.min(nyquistSafe, f1 * 1.0005);
              this.#mode2Hz[v] = Math.min(nyquistSafe, f2 * 1.0007);
            }
            sample += (0.62 * Math.sin(p1) + 0.38 * Math.sin(p2)) * mEnv;
          }
          this.#modeEnv[v] = mEnv * (this.#modeDecay[v] ?? 0.99);
        }

        const voiced = sample * atk;
        if (mono) {
          const m = voiced * Math.SQRT1_2;
          sumL += m;
          sumR += m;
        } else {
          sumL += voiced * (this.#panL[v] ?? Math.SQRT1_2);
          sumR += voiced * (this.#panR[v] ?? Math.SQRT1_2);
        }
      }

      this.#activeVoices = alive;
      const outL = softLimit(sumL * g);
      left[i] = outL;
      if (hasRight) {
        right[i] = mono ? outL : softLimit(sumR * g);
      }
    }

    for (let v = 0; v < VOICE_SLOTS; v++) {
      if (this.#active[v] === 1) this.#svf[v]?.flush();
    }
    this.#currentGain = g <= 1e-6 && targetGain === 0 ? 0 : flushDenormal(g);
    this.frames += count;
  }
}
