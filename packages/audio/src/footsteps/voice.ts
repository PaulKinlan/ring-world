// Zero-allocation 4-slot polyphonic procedural material-aware footstep & ground-impact synthesizer
// (`docs/design/25-audio.md` #2, `#1172`). Pure TypeScript + synchronous <= 4 KiB WAT/WASM DSP
// acceleration with zero Web Audio globals and clean TS fallback when `WebAssembly` is absent.
import { airDensityScale, ringSeedToAudioSeed } from '../ambience/params.ts';
import {
  clampFinite,
  flushDenormal,
  safeSampleRate,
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
import {
  claimFootstepsWasmKernel,
  FOOTSTEPS_MAX_BLOCK_SAMPLES,
  FOOTSTEPS_STATE_BYTES,
  FOOTSTEPS_VOICE_SLOTS,
  FOOTSTEPS_WORKLET_QUANTUM,
  type FootstepsWasmOwner,
  HDR_ACTIVE_VOICES_I32,
  HDR_COUNT_I32,
  HDR_CURRENT_GAIN_F64,
  HDR_GAIN_ALPHA_F64,
  HDR_HAS_RIGHT_I32,
  HDR_MONO_I32,
  HDR_NOISE_RNG_U32,
  HDR_NYQUIST_SAFE_F64,
  HDR_TARGET_GAIN_F64,
  HDR_TWO_PI_OVER_SR_F64,
  isFootstepsWasmOwner,
  releaseFootstepsWasmOwner,
  SLOT_BASE_BYTES,
  SLOT_F64_MODE_DECAY,
  SLOT_F64_MODE_ENV,
  SLOT_F64_MODE1_HZ,
  SLOT_F64_MODE1_PHASE,
  SLOT_F64_MODE2_HZ,
  SLOT_F64_MODE2_PHASE,
  SLOT_F64_NOISE_DECAY,
  SLOT_F64_NOISE_ENV,
  SLOT_F64_NOISE_PULSE_RATE,
  SLOT_F64_PAN_L,
  SLOT_F64_PAN_R,
  SLOT_F64_SVF_A1,
  SLOT_F64_SVF_A2,
  SLOT_F64_SVF_A3,
  SLOT_F64_SVF_IC1,
  SLOT_F64_SVF_IC2,
  SLOT_F64_THUMP_DECAY,
  SLOT_F64_THUMP_ENV,
  SLOT_F64_THUMP_HZ,
  SLOT_F64_THUMP_PHASE,
  SLOT_I32_ACTIVE,
  SLOT_I32_AGE,
  SLOT_I32_ATTACK_SAMPLES,
  SLOT_I32_BUBBLE_CHIRP,
  SLOT_STRIDE_F64,
  SLOT_STRIDE_I32,
} from './wasm/index.ts';

const VOICE_SLOTS = FOOTSTEPS_VOICE_SLOTS;
const SLOT_BASE_I32 = SLOT_BASE_BYTES >>> 2;
const SLOT_BASE_F64 = SLOT_BASE_BYTES >>> 3;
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
  readonly #panScratch = new Float32Array(2);

  // Pre-allocated single state buffer shared cleanly between WASM kernel and TS fallback.
  readonly #stateBuf = new ArrayBuffer(FOOTSTEPS_STATE_BYTES);
  readonly #stateU32 = new Uint32Array(this.#stateBuf);
  readonly #stateI32 = new Int32Array(this.#stateBuf);
  readonly #stateF64 = new Float64Array(this.#stateBuf);
  readonly #wasmOwner: FootstepsWasmOwner = {
    pullFromWasmState: (wasmStateU32: Uint32Array) => {
      this.#stateU32.set(wasmStateU32);
    },
  };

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
    const initAir = Math.min(
      1.25,
      airDensityScale(
        this.#sanitized.airDensity,
        this.#sanitized.heightM,
        this.#sanitized.airThicknessM,
      ),
    );
    this.#stateF64[HDR_CURRENT_GAIN_F64] = initAir * this.#sanitized.gain;
    this.#stateF64[HDR_GAIN_ALPHA_F64] = 1 - Math.exp(-1 / (GAIN_SMOOTH_S * sr));
    this.#stateF64[HDR_TWO_PI_OVER_SR_F64] = TWO_PI / sr;
    this.#stateF64[HDR_NYQUIST_SAFE_F64] = sr * 0.44;
    this.#stateU32[HDR_NOISE_RNG_U32] = (s ^ 0x85a3_08d3) >>> 0 || 1;
    this.#stateI32[HDR_ACTIVE_VOICES_I32] = 0;
  }

  get activeVoices(): number {
    const owned = isFootstepsWasmOwner(this.#wasmOwner);
    return (
      (owned ? owned.memI32[HDR_ACTIVE_VOICES_I32] : this.#stateI32[HDR_ACTIVE_VOICES_I32]) ?? 0
    );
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
    releaseFootstepsWasmOwner(this.#wasmOwner);

    const matId = resolveFootstepMaterialId(material);
    const prof = MATERIAL_PROFILES[matId] ?? DEFAULT_PROFILE;
    const safeInt = clampFinite(intensity, 0.1, 1, 0.65);
    const isLand = kind === 'land';
    const safePan = isLand ? 0 : clampFinite(pan, -1, 1, 0);

    // Find a free slot or steal the quietest active slot.
    let slot = -1;
    let quietest = 0;
    let quietVal = 1e9;
    const f64 = this.#stateF64;
    const i32 = this.#stateI32;
    for (let i = 0; i < VOICE_SLOTS; i++) {
      const iBase = SLOT_BASE_I32 + i * SLOT_STRIDE_I32;
      if (i32[iBase + SLOT_I32_ACTIVE] === 0) {
        slot = i;
        break;
      }
      const fBase = SLOT_BASE_F64 + i * SLOT_STRIDE_F64;
      const energy =
        (f64[fBase + SLOT_F64_THUMP_ENV] ?? 0) +
        (f64[fBase + SLOT_F64_NOISE_ENV] ?? 0) +
        (f64[fBase + SLOT_F64_MODE_ENV] ?? 0);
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

    const iBase = SLOT_BASE_I32 + slot * SLOT_STRIDE_I32;
    const fBase = SLOT_BASE_F64 + slot * SLOT_STRIDE_F64;

    i32[iBase + SLOT_I32_ACTIVE] = 1;
    i32[iBase + SLOT_I32_AGE] = 0;
    i32[iBase + SLOT_I32_ATTACK_SAMPLES] = Math.max(8, Math.round((isLand ? 0.0025 : 0.0035) * sr));
    i32[iBase + SLOT_I32_BUBBLE_CHIRP] = prof.bubbleChirp;

    f64[fBase + SLOT_F64_THUMP_PHASE] = 0;
    f64[fBase + SLOT_F64_THUMP_HZ] = prof.thumpHz * pitchJitter * (isLand ? 0.84 : 1);
    f64[fBase + SLOT_F64_THUMP_ENV] = prof.thumpMix * safeInt * landBodyBoost * 0.62;
    f64[fBase + SLOT_F64_THUMP_DECAY] = Math.exp(-5.0 / (prof.thumpDurS * landDurScale * sr));

    f64[fBase + SLOT_F64_NOISE_ENV] = prof.noiseMix * safeInt * (isLand ? 1.2 : 1) * 0.72;
    f64[fBase + SLOT_F64_NOISE_DECAY] = Math.exp(-5.0 / (prof.noiseDurS * landDurScale * sr));
    f64[fBase + SLOT_F64_NOISE_PULSE_RATE] = Math.fround(
      prof.grainPulses > 0 ? (TWO_PI * prof.grainPulses) / (prof.noiseDurS * landDurScale * sr) : 0,
    );

    f64[fBase + SLOT_F64_MODE1_PHASE] = 0;
    f64[fBase + SLOT_F64_MODE2_PHASE] = 0;
    f64[fBase + SLOT_F64_MODE1_HZ] = prof.mode1Hz * pitchJitter;
    f64[fBase + SLOT_F64_MODE2_HZ] = prof.mode2Hz * pitchJitter;
    f64[fBase + SLOT_F64_MODE_ENV] = prof.modeMix * safeInt * 0.48;
    f64[fBase + SLOT_F64_MODE_DECAY] = Math.exp(-5.0 / (prof.modeDurS * landDurScale * sr));

    writeConstantPowerPan(safePan, false, this.#panScratch, 0);
    f64[fBase + SLOT_F64_PAN_L] = Math.fround(this.#panScratch[0] ?? Math.SQRT1_2);
    f64[fBase + SLOT_F64_PAN_R] = Math.fround(this.#panScratch[1] ?? Math.SQRT1_2);

    // Inline Zavalishin TPT SVF setup matching `TptSvf.set` identically.
    const maxFc = sr * 0.45;
    const minFc = Math.min(20, maxFc);
    const fc = clampFinite(prof.noiseHz * brightJitter, minFc, maxFc, Math.min(1000, maxFc));
    const safeQ = clampFinite(prof.noiseQ, 0.5, 40, Math.SQRT1_2);
    const tanG = Math.tan((Math.PI * fc) / sr);
    const a1 = 1 / (1 + tanG * (tanG + 1 / safeQ));
    const a2 = tanG * a1;
    f64[fBase + SLOT_F64_SVF_IC1] = 0;
    f64[fBase + SLOT_F64_SVF_IC2] = 0;
    f64[fBase + SLOT_F64_SVF_A1] = a1;
    f64[fBase + SLOT_F64_SVF_A2] = a2;
    f64[fBase + SLOT_F64_SVF_A3] = tanG * a2;

    this.#totalTriggered++;
    i32[HDR_ACTIVE_VOICES_I32] = Math.min(VOICE_SLOTS, (i32[HDR_ACTIVE_VOICES_I32] ?? 0) + 1);
  }

  /** Clears all active voices immediately. */
  reset(): void {
    releaseFootstepsWasmOwner(this.#wasmOwner);
    const i32 = this.#stateI32;
    const f64 = this.#stateF64;
    i32[HDR_ACTIVE_VOICES_I32] = 0;
    for (let i = 0; i < VOICE_SLOTS; i++) {
      const iBase = SLOT_BASE_I32 + i * SLOT_STRIDE_I32;
      const fBase = SLOT_BASE_F64 + i * SLOT_STRIDE_F64;
      i32[iBase + SLOT_I32_ACTIVE] = 0;
      f64[fBase + SLOT_F64_SVF_IC1] = 0;
      f64[fBase + SLOT_F64_SVF_IC2] = 0;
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
    if (
      !(left instanceof Float32Array) ||
      (right !== null && !(right instanceof Float32Array)) ||
      !Number.isFinite(n) ||
      n <= 0
    ) {
      return;
    }
    const count = Math.min(Math.floor(n), left.length, right ? right.length : left.length);
    if (count <= 0) return;

    const p = sanitizeFootstepParams(params, this.#sanitized);
    const airScale = Math.min(1.25, airDensityScale(p.airDensity, p.heightM, p.airThicknessM));
    const targetGain = airScale * p.gain;

    const owned = isFootstepsWasmOwner(this.#wasmOwner);
    const curVoices =
      (owned ? owned.memI32[HDR_ACTIVE_VOICES_I32] : this.#stateI32[HDR_ACTIVE_VOICES_I32]) ?? 0;
    const curGain =
      (owned ? owned.memF64[HDR_CURRENT_GAIN_F64] : this.#stateF64[HDR_CURRENT_GAIN_F64]) ?? 0;

    // Fast exact-silence path when completely idle or in vacuum/muted.
    if (curVoices === 0 || airScale <= 0 || (targetGain <= 0 && curGain <= 1e-6)) {
      if (airScale <= 0 || targetGain <= 0) {
        if (curVoices > 0) this.reset();
        this.#stateF64[HDR_CURRENT_GAIN_F64] = 0;
        const stillOwned = isFootstepsWasmOwner(this.#wasmOwner);
        if (stillOwned) stillOwned.memF64[HDR_CURRENT_GAIN_F64] = 0;
      }
      left.fill(0, 0, count);
      if (right) right.fill(0, 0, count);
      this.frames += count;
      return;
    }

    const hasRight = right !== null;
    const mono = p.mono || !hasRight;

    const kernel = claimFootstepsWasmKernel(this.#wasmOwner, this.#stateU32);
    if (kernel) {
      const kF64 = kernel.memF64;
      const kI32 = kernel.memI32;
      kF64[HDR_TARGET_GAIN_F64] = targetGain;
      kI32[HDR_MONO_I32] = mono ? 1 : 0;
      kI32[HDR_HAS_RIGHT_I32] = hasRight ? 1 : 0;
      if (count === FOOTSTEPS_WORKLET_QUANTUM) {
        kI32[HDR_COUNT_I32] = FOOTSTEPS_WORKLET_QUANTUM;
        kernel.renderBlock();
        left.set(kernel.q128L);
        if (hasRight) right.set(kernel.q128R);
      } else {
        let offset = 0;
        while (offset < count) {
          const chunk = Math.min(FOOTSTEPS_MAX_BLOCK_SAMPLES, count - offset);
          kI32[HDR_COUNT_I32] = chunk;
          kernel.renderBlock();
          left.set(kernel.outL.subarray(0, chunk), offset);
          if (hasRight) {
            right.set(kernel.outR.subarray(0, chunk), offset);
          }
          offset += chunk;
        }
      }
      this.frames += count;
      return;
    }

    // Pure TypeScript fallback path (exact algorithmic parity for workerd / no-WebAssembly).
    const f64 = this.#stateF64;
    const i32 = this.#stateI32;
    const u32 = this.#stateU32;
    const twoPiOverSr = f64[HDR_TWO_PI_OVER_SR_F64] ?? TWO_PI / this.sampleRate;
    const nyquistSafe = f64[HDR_NYQUIST_SAFE_F64] ?? this.sampleRate * 0.44;
    const alpha = f64[HDR_GAIN_ALPHA_F64] ?? 0;
    let g = f64[HDR_CURRENT_GAIN_F64] ?? 0;
    let rng = u32[HDR_NOISE_RNG_U32] ?? 1;
    let alive = i32[HDR_ACTIVE_VOICES_I32] ?? 0;

    for (let i = 0; i < count; i++) {
      g += (targetGain - g) * alpha;
      let sumL = 0;
      let sumR = 0;
      alive = 0;

      for (let v = 0; v < VOICE_SLOTS; v++) {
        const iBase = SLOT_BASE_I32 + v * SLOT_STRIDE_I32;
        if (i32[iBase + SLOT_I32_ACTIVE] === 0) continue;
        const fBase = SLOT_BASE_F64 + v * SLOT_STRIDE_F64;
        const tEnv = f64[fBase + SLOT_F64_THUMP_ENV] ?? 0;
        const nEnv = f64[fBase + SLOT_F64_NOISE_ENV] ?? 0;
        const mEnv = f64[fBase + SLOT_F64_MODE_ENV] ?? 0;
        if (tEnv < 1e-5 && nEnv < 1e-5 && mEnv < 1e-5) {
          i32[iBase + SLOT_I32_ACTIVE] = 0;
          f64[fBase + SLOT_F64_SVF_IC1] = 0;
          f64[fBase + SLOT_F64_SVF_IC2] = 0;
          continue;
        }
        alive++;

        const age = i32[iBase + SLOT_I32_AGE] ?? 0;
        const atkLen = i32[iBase + SLOT_I32_ATTACK_SAMPLES] ?? 16;
        const atk = age < atkLen ? 0.5 - 0.5 * Math.cos((Math.PI * age) / atkLen) : 1;
        i32[iBase + SLOT_I32_AGE] = age + 1;

        let sample = 0;

        // 1. Low-frequency impact thump (pitch-dropping slightly for physical weight).
        if (tEnv >= 1e-5) {
          const fThump = Math.min(nyquistSafe, f64[fBase + SLOT_F64_THUMP_HZ] ?? 100);
          let pT = (f64[fBase + SLOT_F64_THUMP_PHASE] ?? 0) + fThump * twoPiOverSr;
          if (pT >= TWO_PI) pT -= TWO_PI;
          f64[fBase + SLOT_F64_THUMP_PHASE] = pT;
          f64[fBase + SLOT_F64_THUMP_HZ] = Math.max(45, fThump * 0.9994);
          sample += Math.sin(pT) * tEnv;
          f64[fBase + SLOT_F64_THUMP_ENV] = tEnv * (f64[fBase + SLOT_F64_THUMP_DECAY] ?? 0.99);
        }

        // 2. Band-shaped surface texture noise (with granular crunch modulation for sand/snow).
        if (nEnv >= 1e-5) {
          rng ^= rng << 13;
          rng ^= rng >>> 17;
          rng ^= rng << 5;
          rng = rng >>> 0;
          const nIn = rng / 2_147_483_648 - 1;
          const ic1 = f64[fBase + SLOT_F64_SVF_IC1] ?? 0;
          const ic2 = f64[fBase + SLOT_F64_SVF_IC2] ?? 0;
          const a1 = f64[fBase + SLOT_F64_SVF_A1] ?? 0;
          const a2 = f64[fBase + SLOT_F64_SVF_A2] ?? 0;
          const a3 = f64[fBase + SLOT_F64_SVF_A3] ?? 0;
          const v3 = nIn - ic2;
          const v1 = a1 * ic1 + a2 * v3;
          const v2 = ic2 + a2 * ic1 + a3 * v3;
          f64[fBase + SLOT_F64_SVF_IC1] = 2 * v1 - ic1;
          f64[fBase + SLOT_F64_SVF_IC2] = 2 * v2 - ic2;

          const pulseRate = f64[fBase + SLOT_F64_NOISE_PULSE_RATE] ?? 0;
          const grainMod = pulseRate > 0 ? 0.45 + 0.55 * Math.abs(Math.sin(age * pulseRate)) : 1;
          sample += v1 * nEnv * grainMod;
          f64[fBase + SLOT_F64_NOISE_ENV] = nEnv * (f64[fBase + SLOT_F64_NOISE_DECAY] ?? 0.99);
        }

        // 3. Modal stone/scrith/metal resonances or rising water-bubble chirp.
        if (mEnv >= 1e-5) {
          const f1 = Math.min(nyquistSafe, f64[fBase + SLOT_F64_MODE1_HZ] ?? 0);
          const f2 = Math.min(nyquistSafe, f64[fBase + SLOT_F64_MODE2_HZ] ?? 0);
          if (f1 > 0) {
            let p1 = (f64[fBase + SLOT_F64_MODE1_PHASE] ?? 0) + f1 * twoPiOverSr;
            if (p1 >= TWO_PI) p1 -= TWO_PI;
            f64[fBase + SLOT_F64_MODE1_PHASE] = p1;
            let p2 = (f64[fBase + SLOT_F64_MODE2_PHASE] ?? 0) + f2 * twoPiOverSr;
            if (p2 >= TWO_PI) p2 -= TWO_PI;
            f64[fBase + SLOT_F64_MODE2_PHASE] = p2;
            if (i32[iBase + SLOT_I32_BUBBLE_CHIRP] === 1) {
              f64[fBase + SLOT_F64_MODE1_HZ] = Math.min(nyquistSafe, f1 * 1.0005);
              f64[fBase + SLOT_F64_MODE2_HZ] = Math.min(nyquistSafe, f2 * 1.0007);
            }
            sample += (0.62 * Math.sin(p1) + 0.38 * Math.sin(p2)) * mEnv;
          }
          f64[fBase + SLOT_F64_MODE_ENV] = mEnv * (f64[fBase + SLOT_F64_MODE_DECAY] ?? 0.99);
        }

        const voiced = sample * atk;
        if (mono) {
          const m = voiced * Math.SQRT1_2;
          sumL += m;
          sumR += m;
        } else {
          sumL += voiced * (f64[fBase + SLOT_F64_PAN_L] ?? Math.SQRT1_2);
          sumR += voiced * (f64[fBase + SLOT_F64_PAN_R] ?? Math.SQRT1_2);
        }
      }

      const outL = softLimit(sumL * g);
      left[i] = outL;
      if (hasRight) {
        right[i] = mono ? outL : softLimit(sumR * g);
      }
    }

    for (let v = 0; v < VOICE_SLOTS; v++) {
      const iBase = SLOT_BASE_I32 + v * SLOT_STRIDE_I32;
      if (i32[iBase + SLOT_I32_ACTIVE] === 1) {
        const fBase = SLOT_BASE_F64 + v * SLOT_STRIDE_F64;
        f64[fBase + SLOT_F64_SVF_IC1] = flushDenormal(f64[fBase + SLOT_F64_SVF_IC1] ?? 0);
        f64[fBase + SLOT_F64_SVF_IC2] = flushDenormal(f64[fBase + SLOT_F64_SVF_IC2] ?? 0);
      }
    }
    f64[HDR_CURRENT_GAIN_F64] = g <= 1e-6 && targetGain === 0 ? 0 : flushDenormal(g);
    u32[HDR_NOISE_RNG_U32] = rng;
    i32[HDR_ACTIVE_VOICES_I32] = alive;
    this.frames += count;
  }
}
