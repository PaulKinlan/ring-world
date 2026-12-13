// Zero-allocation procedural DSP engine for `BuildersGateProcessor`
// (`arcward-builders-gate`, M6 Beyond the Ring), backed by shared `dsp-wasm/modal-simd`.
import { clamp, computeTptSvfCoeffs, flushDenormal, onePoleAlpha } from '../dsp-wasm/dsp-shared.ts';
import {
  MODAL_ARR_ACTIVE,
  MODAL_ARR_DECAY_MUL,
  MODAL_ARR_ENV,
  MODAL_ARR_OVERTONE_AMP,
  MODAL_ARR_OVERTONE_RATIO,
  MODAL_ARR_PAN_L,
  MODAL_ARR_PAN_R,
  MODAL_ARR_PHASE_INC,
  MODAL_ARR_SHIMMER_DEPTH,
  MODAL_ARR_SHIMMER_INC,
  MODAL_ARR_TARGET_AMP,
  MODAL_F32_CEIL,
  MODAL_F32_KNEE,
  MODAL_F32_MASTER_ALPHA,
  MODAL_F32_MASTER_ENV,
  MODAL_F32_MASTER_TGT,
  MODAL_F32_NOISE_GAIN_L,
  MODAL_F32_NOISE_GAIN_R,
  MODAL_F32_PEAK,
  MODAL_F32_SVF_A1,
  MODAL_F32_SVF_A2,
  MODAL_F32_SVF_A3,
  MODAL_F32_SVF_BP_W,
  MODAL_I32_MONO,
  MODAL_I32_QUAD_COUNT,
  MODAL_I32_SVF_ENABLE,
  MODAL_U32_RNG4,
  type ModalSimdInstance,
} from '../dsp-wasm/modal-simd/index.ts';
import { safeSampleRate, writeConstantPowerPan } from '../soundscape/dsp.ts';
import {
  BUILDERS_GATE_MAX_SURGES,
  type BuildersGateSample,
  type BuildersGateSampleInput,
  type BuildersGateStats,
  type BuildersGateTargets,
  computeBuildersGateTargets,
  emptyBuildersGateSample,
  mergeBuildersGateSample,
  resolveBuildersGateChoirFreqs,
  sanitizeBuildersGateSample,
} from './types.ts';
import { BUILDERS_GATE_WASM_MAX_FRAMES, createBuildersGateSimdKernel } from './wasm/index.ts';

const SILENT_ENV_EPS = 1e-6;
const SMOOTH_TAU_S = 0.045;
const SURGE_OFFSET = 8; // Slots 0..3 choir, 4..5 rail/gyro, 8..15 surge pairs

export class BuildersGateEngine {
  readonly #sr: number;
  readonly #invSr: number;
  readonly #smoothAlpha: number;
  readonly #sample: BuildersGateSample;
  readonly #k: ModalSimdInstance;
  #targets: BuildersGateTargets;

  readonly #panScratch = new Float32Array(2);
  readonly #choirFreqs = new Float64Array(4);
  #nextSurgeSlot = 0;

  #choirEnv = 0;
  #hushEnv = 0;
  #railEnv = 0;
  #railHzEnv = 55;
  #gainEnv = 0;

  #blocks = 0;
  #surgeCount = 0;
  #peakAbs = 0;

  constructor(sampleRate: number, initialSample?: Readonly<BuildersGateSampleInput>) {
    this.#sr = safeSampleRate(sampleRate);
    this.#invSr = 1 / this.#sr;
    this.#smoothAlpha = onePoleAlpha(this.#sr, SMOOTH_TAU_S);
    this.#sample = sanitizeBuildersGateSample(initialSample, emptyBuildersGateSample());
    this.#targets = computeBuildersGateTargets(this.#sample);
    this.#syncChoirPalette(this.#sample.seed);
    this.#k = createBuildersGateSimdKernel();
    this.#configureKernel();
  }

  #configureKernel(): void {
    const k = this.#k;
    k.i32[MODAL_I32_QUAD_COUNT] = 4;
    k.i32[MODAL_I32_SVF_ENABLE] = 1;
    const seed = this.#sample.seed >>> 0 || 1;
    k.u32[MODAL_U32_RNG4] = seed;
    k.u32[MODAL_U32_RNG4 + 1] = (seed ^ 0x9e37_79b9) >>> 0 || 2;
    const [a1, a2, a3] = computeTptSvfCoeffs(290, 1.35, this.#sr);
    k.f32[MODAL_F32_SVF_A1] = a1;
    k.f32[MODAL_F32_SVF_A2] = a2;
    k.f32[MODAL_F32_SVF_A3] = a3;
    k.f32[MODAL_F32_SVF_BP_W] = 1;
    k.f32[MODAL_F32_KNEE] = 0.72;
    k.f32[MODAL_F32_CEIL] = 0.9;
    k.f32[MODAL_F32_MASTER_ENV] = this.#gainEnv;
    k.f32[MODAL_F32_MASTER_ALPHA] = this.#smoothAlpha;
  }

  #syncChoirPalette(seed: number): void {
    const freqs = resolveBuildersGateChoirFreqs(seed);
    this.#choirFreqs[0] = freqs[0];
    this.#choirFreqs[1] = freqs[1];
    this.#choirFreqs[2] = freqs[2];
    this.#choirFreqs[3] = freqs[3];
  }

  get sample(): Readonly<BuildersGateSample> {
    return this.#sample;
  }

  get targets(): Readonly<BuildersGateTargets> {
    return this.#targets;
  }

  setSample(patch: Readonly<BuildersGateSampleInput> | null | undefined): BuildersGateTargets {
    const prevSeed = this.#sample.seed;
    mergeBuildersGateSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#syncChoirPalette(this.#sample.seed);
    }
    this.#targets = computeBuildersGateTargets(this.#sample);
    return this.#targets;
  }

  triggerHarmonicSurge(strength = 0.8, pan = 0): void {
    if (!this.#targets.canConduct) return;
    const s = clamp(strength, 0.05, 1);
    const p = clamp(pan, -1, 1);
    const slot = this.#nextSurgeSlot;
    this.#nextSurgeSlot = (slot + 1) % BUILDERS_GATE_MAX_SURGES;

    const root = this.#choirFreqs[1] ?? 330;
    const ninth = this.#choirFreqs[2] ?? 495;
    writeConstantPowerPan(p, this.#targets.monoAudio, this.#panScratch, 0);
    const panL = this.#panScratch[0] ?? Math.SQRT1_2;
    const panR = this.#panScratch[1] ?? Math.SQRT1_2;
    const decay = Math.exp(-this.#invSr / 0.85);

    this.#k.setSlot(SURGE_OFFSET + slot, {
      active: true,
      phaseIncTurns: root * this.#invSr,
      env: s * 0.16,
      decayMul: decay,
      targetAmp: -1,
      panL,
      panR,
    });
    this.#k.setSlot(SURGE_OFFSET + 4 + slot, {
      active: true,
      phaseIncTurns: ninth * this.#invSr,
      env: s * 0.12,
      decayMul: decay,
      targetAmp: -1,
      panL,
      panR,
    });
    this.#surgeCount++;
  }

  reset(): void {
    this.#choirEnv = 0;
    this.#hushEnv = 0;
    this.#railEnv = 0;
    this.#gainEnv = 0;
    this.#peakAbs = 0;
    this.#k.reset();
    this.#configureKernel();
  }

  stats(): BuildersGateStats {
    let activeSurges = 0;
    for (let i = 0; i < BUILDERS_GATE_MAX_SURGES; i++) {
      if ((this.#k.i32[MODAL_ARR_ACTIVE + SURGE_OFFSET + i] ?? 0) !== 0) activeSurges++;
    }
    return {
      blocks: this.#blocks,
      activeSurges,
      surgeCount: this.#surgeCount,
      choirEnv: this.#choirEnv,
      hushEnv: this.#hushEnv,
      railEnv: this.#railEnv,
      peakAbs: this.#peakAbs,
    };
  }

  renderBlock(outL: Float32Array, outR?: Float32Array | null): void {
    const n = outR ? Math.min(outL.length, outR.length) : outL.length;
    if (n <= 0) return;
    this.#blocks++;

    const t = this.#targets;
    const k = this.#k;

    if (!t.canConduct) {
      for (let i = 0; i < 8; i++) {
        k.i32[MODAL_ARR_ACTIVE + SURGE_OFFSET + i] = 0;
        k.f32[MODAL_ARR_ENV + SURGE_OFFSET + i] = 0;
      }
    }

    let activeSurges = 0;
    for (let i = 0; i < BUILDERS_GATE_MAX_SURGES; i++) {
      if ((k.i32[MODAL_ARR_ACTIVE + SURGE_OFFSET + i] ?? 0) !== 0) activeSurges++;
    }

    if (
      !t.active &&
      activeSurges === 0 &&
      this.#choirEnv <= SILENT_ENV_EPS &&
      this.#hushEnv <= SILENT_ENV_EPS &&
      this.#railEnv <= SILENT_ENV_EPS &&
      this.#gainEnv <= SILENT_ENV_EPS
    ) {
      this.#choirEnv = 0;
      this.#hushEnv = 0;
      this.#railEnv = 0;
      this.#gainEnv = 0;
      k.f32[MODAL_F32_MASTER_ENV] = 0;
      outL.fill(0, 0, n);
      if (outR) outR.fill(0, 0, n);
      return;
    }

    const alpha = this.#smoothAlpha;
    const mono = t.monoAudio || !outR;
    const lfoHz = t.reducedMotion ? 0.06 : 0.14;
    writeConstantPowerPan(t.gatePan, mono, this.#panScratch, 0);
    const gatePanL = this.#panScratch[0] ?? Math.SQRT1_2;
    const gatePanR = this.#panScratch[1] ?? Math.SQRT1_2;

    const targetChoir = t.active ? t.gateChoir : 0;
    const targetHush = t.active ? t.orbitalCabinHush : 0;
    const targetRail = t.active ? t.railResonance : 0;
    const targetGain = t.active ? t.masterGain : 0;

    k.i32[MODAL_I32_MONO] = mono ? 1 : 0;
    k.f32[MODAL_F32_MASTER_TGT] = targetGain;
    k.f32[MODAL_F32_MASTER_ALPHA] = alpha;

    for (let offset = 0; offset < n; offset += BUILDERS_GATE_WASM_MAX_FRAMES) {
      const chunk = Math.min(BUILDERS_GATE_WASM_MAX_FRAMES, n - offset);
      const blockAlpha = 1 - (1 - alpha) ** chunk;

      this.#choirEnv += (targetChoir - this.#choirEnv) * blockAlpha;
      this.#hushEnv += (targetHush - this.#hushEnv) * blockAlpha;
      this.#railEnv += (targetRail - this.#railEnv) * blockAlpha;
      this.#railHzEnv += (t.railHz - this.#railHzEnv) * blockAlpha;

      const hushGain = this.#hushEnv * 0.22;
      k.i32[MODAL_I32_SVF_ENABLE] = hushGain > 1e-6 ? 1 : 0;
      k.f32[MODAL_F32_NOISE_GAIN_L] = hushGain;
      k.f32[MODAL_F32_NOISE_GAIN_R] = hushGain;

      const choirOn = this.#choirEnv > SILENT_ENV_EPS || targetChoir > 0;
      const choirWeights = [0.22, 0.18, 0.14, 0.12] as const;
      for (let s = 0; s < 4; s++) {
        k.i32[MODAL_ARR_ACTIVE + s] = choirOn ? -1 : 0;
        k.f32[MODAL_ARR_PHASE_INC + s] = (this.#choirFreqs[s] ?? 220) * this.#invSr;
        k.f32[MODAL_ARR_DECAY_MUL + s] = alpha;
        k.f32[MODAL_ARR_TARGET_AMP + s] = targetChoir * (choirWeights[s] ?? 0.15) * 0.72;
        k.f32[MODAL_ARR_PAN_L + s] = gatePanL;
        k.f32[MODAL_ARR_PAN_R + s] = gatePanR;
        k.f32[MODAL_ARR_SHIMMER_INC + s] = lfoHz * this.#invSr;
        k.f32[MODAL_ARR_SHIMMER_DEPTH + s] = 0.28 / 0.72;
        k.f32[MODAL_ARR_OVERTONE_RATIO + s] = 2;
        k.f32[MODAL_ARR_OVERTONE_AMP + s] = s === 0 ? 0.15 : 0;
      }

      // Slot 4: pressurized gyro hum; Slot 5: magnetic launch rail + odd 3rd harmonic.
      const gyroOn = this.#hushEnv > SILENT_ENV_EPS || targetHush > 0;
      k.i32[MODAL_ARR_ACTIVE + 4] = gyroOn ? -1 : 0;
      k.f32[MODAL_ARR_PHASE_INC + 4] = 96 * this.#invSr;
      k.f32[MODAL_ARR_DECAY_MUL + 4] = alpha;
      k.f32[MODAL_ARR_TARGET_AMP + 4] = targetHush * 0.08;
      k.f32[MODAL_ARR_PAN_L + 4] = Math.SQRT1_2;
      k.f32[MODAL_ARR_PAN_R + 4] = Math.SQRT1_2;

      const railOn = this.#railEnv > SILENT_ENV_EPS || targetRail > 0;
      k.i32[MODAL_ARR_ACTIVE + 5] = railOn ? -1 : 0;
      k.f32[MODAL_ARR_PHASE_INC + 5] = this.#railHzEnv * this.#invSr;
      k.f32[MODAL_ARR_DECAY_MUL + 5] = alpha;
      k.f32[MODAL_ARR_TARGET_AMP + 5] = targetRail * 0.24;
      k.f32[MODAL_ARR_PAN_L + 5] = Math.SQRT1_2;
      k.f32[MODAL_ARR_PAN_R + 5] = Math.SQRT1_2;
      k.f32[MODAL_ARR_OVERTONE_RATIO + 5] = 3;
      k.f32[MODAL_ARR_OVERTONE_AMP + 5] = 0.35;

      k.renderBlock(chunk);
      outL.set(k.outL.subarray(0, chunk), offset);
      if (outR) outR.set(k.outR.subarray(0, chunk), offset);
      const bPeak = k.f32[MODAL_F32_PEAK] ?? 0;
      if (bPeak > this.#peakAbs) this.#peakAbs = bPeak;
    }

    this.#choirEnv = flushDenormal(
      this.#choirEnv < SILENT_ENV_EPS && targetChoir === 0 ? 0 : this.#choirEnv,
    );
    this.#hushEnv = flushDenormal(
      this.#hushEnv < SILENT_ENV_EPS && targetHush === 0 ? 0 : this.#hushEnv,
    );
    this.#railEnv = flushDenormal(
      this.#railEnv < SILENT_ENV_EPS && targetRail === 0 ? 0 : this.#railEnv,
    );
    this.#gainEnv = flushDenormal(
      (k.f32[MODAL_F32_MASTER_ENV] ?? 0) < SILENT_ENV_EPS && targetGain === 0
        ? 0
        : (k.f32[MODAL_F32_MASTER_ENV] ?? 0),
    );
    k.f32[MODAL_F32_MASTER_ENV] = this.#gainEnv;
  }
}
