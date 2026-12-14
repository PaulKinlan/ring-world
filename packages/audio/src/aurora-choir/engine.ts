// Zero-allocation procedural DSP engine for `AuroraChoirProcessor` (`arcward-aurora-choir`),
// backed by shared `dsp-wasm/modal-simd`.
import {
  clamp,
  clamp01,
  computeTptSvfCoeffs,
  flushDenormal,
  nextXorshift32,
  onePoleAlpha,
} from '../dsp-wasm/dsp-shared.ts';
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
import {
  AURORA_CHOIR_MAX_VOICES,
  type AuroraChoirSample,
  type AuroraChoirSampleInput,
  type AuroraChoirStats,
  type AuroraChoirTargets,
  computeAuroraChoirTargets,
  emptyAuroraChoirSample,
  mergeAuroraChoirSample,
} from './types.ts';
import { AURORA_CHOIR_WASM_MAX_FRAMES, createAuroraChoirSimdKernel } from './wasm/index.ts';

const SMOOTH_TAU_S = 0.045;
const CHOIR_LFO_HZ = 0.14;
const SILENCE_EPS = 1e-6;
const VOICE_OFFSET = 4; // Slots 0..3 continuous choir; slots 4..9 glints & chimes

export class AuroraChoirEngine {
  readonly sampleRate: number;
  readonly #invSr: number;
  readonly #alpha: number;
  readonly #sample: AuroraChoirSample;
  readonly #k: ModalSimdInstance;
  #targets: AuroraChoirTargets;

  #rngState: number;
  #smoothChoir = 0;
  #smoothWhisper = 0;
  #smoothMaster = 0;
  #smoothRootHz = 220;
  #smoothSecondHz = 330;
  #smoothThirdHz = 495;
  #smoothWhisperHz = 1_850;
  #smoothWhisperQ = 1.8;
  #nextVoice = 0;
  #glintCooldownSamples = 0;

  #blocks = 0;
  #glintCount = 0;
  #chimeCount = 0;
  #choirEnv = 0;
  #whisperEnv = 0;
  #peakAbs = 0;

  constructor(sampleRate = 48_000, initial?: Readonly<AuroraChoirSampleInput>) {
    this.sampleRate =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
        ? Math.min(192_000, sampleRate)
        : 48_000;
    this.#invSr = 1 / this.sampleRate;
    this.#alpha = onePoleAlpha(this.sampleRate, SMOOTH_TAU_S);
    this.#sample = mergeAuroraChoirSample(emptyAuroraChoirSample(), initial);
    this.#targets = computeAuroraChoirTargets(this.#sample);
    this.#rngState = this.#sample.seed >>> 0 || 1;
    this.#smoothRootHz = this.#targets.rootHz;
    this.#smoothSecondHz = this.#targets.secondHz;
    this.#smoothThirdHz = this.#targets.thirdHz;
    this.#smoothWhisperHz = this.#targets.whisperHz;
    this.#smoothWhisperQ = this.#targets.whisperQ;
    this.#glintCooldownSamples = Math.floor(this.sampleRate * 0.25);

    this.#k = createAuroraChoirSimdKernel();
    this.#configureKernel();
  }

  #configureKernel(): void {
    const k = this.#k;
    k.i32[MODAL_I32_QUAD_COUNT] = 3;
    k.i32[MODAL_I32_SVF_ENABLE] = 1;
    k.u32[MODAL_U32_RNG4] = this.#rngState;
    k.u32[MODAL_U32_RNG4 + 1] = (this.#rngState ^ 0x2468_ace1) >>> 0 || 2;
    k.f32[MODAL_F32_KNEE] = 0.72;
    k.f32[MODAL_F32_CEIL] = 0.98;
    k.f32[MODAL_F32_MASTER_ENV] = this.#smoothMaster;
    k.f32[MODAL_F32_MASTER_ALPHA] = this.#alpha;
  }

  get sample(): Readonly<AuroraChoirSample> {
    return this.#sample;
  }

  get targets(): Readonly<AuroraChoirTargets> {
    return this.#targets;
  }

  setSample(patch: Readonly<AuroraChoirSampleInput> | null | undefined): AuroraChoirTargets {
    mergeAuroraChoirSample(this.#sample, patch);
    this.#targets = computeAuroraChoirTargets(this.#sample);
    return this.#targets;
  }

  #nextSigned(): number {
    this.#rngState = nextXorshift32(this.#rngState);
    return (this.#rngState | 0) * 4.656612873077393e-10;
  }

  #allocateSlot(): number {
    const i32 = this.#k.i32;
    for (let i = 0; i < AURORA_CHOIR_MAX_VOICES; i++) {
      const idx = (this.#nextVoice + i) % AURORA_CHOIR_MAX_VOICES;
      if ((i32[MODAL_ARR_ACTIVE + VOICE_OFFSET + idx] ?? 0) === 0) {
        this.#nextVoice = (idx + 1) % AURORA_CHOIR_MAX_VOICES;
        return idx;
      }
    }
    const idx = this.#nextVoice;
    this.#nextVoice = (idx + 1) % AURORA_CHOIR_MAX_VOICES;
    return idx;
  }

  triggerCoronaGlint(strength = 0.75, pan = 0, pitchScale = 1): void {
    if (this.#targets.vacuumSilent) return;
    const s = clamp01(strength);
    if (s <= 0.01) return;
    const slot = this.#allocateSlot();
    const p = clamp(pan, -1, 1);
    const scale = clamp(pitchScale, 0.5, 2.0);
    const baseHz = (1_480 + (this.#nextSigned() * 0.5 + 0.5) * 1_900) * scale;
    const angle = (p * 0.5 + 0.5) * (Math.PI * 0.5);
    this.#k.setSlot(VOICE_OFFSET + slot, {
      active: true,
      phaseIncTurns: baseHz * this.#invSr,
      env: 0.22 * s,
      decayMul: Math.exp(-1 / (this.sampleRate * 0.14)),
      targetAmp: -1,
      panL: Math.cos(angle),
      panR: Math.sin(angle),
    });
    this.#glintCount++;
  }

  triggerEclipseChime(strength = 0.85, pan = 0): void {
    if (this.#targets.vacuumSilent) return;
    const s = clamp01(strength);
    if (s <= 0.01) return;
    const slot = this.#allocateSlot();
    const p = clamp(pan, -1, 1);
    const rootHz = this.#targets.rootHz * 2;
    const angle = (p * 0.5 + 0.5) * (Math.PI * 0.5);
    this.#k.setSlot(VOICE_OFFSET + slot, {
      active: true,
      phaseIncTurns: rootHz * this.#invSr,
      env: 0.28 * s,
      decayMul: Math.exp(-1 / (this.sampleRate * 1.1)),
      targetAmp: -1,
      panL: Math.cos(angle),
      panR: Math.sin(angle),
      overtoneRatio: 1.5,
      overtoneAmp: 0.5,
    });
    this.#chimeCount++;
  }

  reset(): void {
    this.#smoothChoir = 0;
    this.#smoothWhisper = 0;
    this.#smoothMaster = 0;
    this.#choirEnv = 0;
    this.#whisperEnv = 0;
    this.#peakAbs = 0;
    this.#k.reset();
    this.#configureKernel();
  }

  stats(): AuroraChoirStats {
    let activeVoices = 0;
    const i32 = this.#k.i32;
    for (let i = 0; i < AURORA_CHOIR_MAX_VOICES; i++) {
      if ((i32[MODAL_ARR_ACTIVE + VOICE_OFFSET + i] ?? 0) !== 0) activeVoices++;
    }
    return {
      blocks: this.#blocks,
      activeVoices,
      glintCount: this.#glintCount,
      chimeCount: this.#chimeCount,
      choirEnv: this.#choirEnv,
      whisperEnv: this.#whisperEnv,
      peakAbs: this.#peakAbs,
    };
  }

  process(outL: Float32Array, outR: Float32Array): void {
    const frames = Math.min(outL.length, outR.length);
    this.#blocks++;
    if (frames <= 0) return;

    const t = this.#targets;
    let hasVoices = false;
    for (let i = 0; i < AURORA_CHOIR_MAX_VOICES; i++) {
      if ((this.#k.i32[MODAL_ARR_ACTIVE + VOICE_OFFSET + i] ?? 0) !== 0) {
        hasVoices = true;
        break;
      }
    }

    if (
      !t.active &&
      !hasVoices &&
      this.#smoothChoir <= SILENCE_EPS &&
      this.#smoothWhisper <= SILENCE_EPS &&
      this.#smoothMaster <= SILENCE_EPS
    ) {
      outL.fill(0, 0, frames);
      outR.fill(0, 0, frames);
      this.#smoothChoir = 0;
      this.#smoothWhisper = 0;
      this.#smoothMaster = 0;
      this.#choirEnv = 0;
      this.#whisperEnv = 0;
      this.#k.f32[MODAL_F32_MASTER_ENV] = 0;
      return;
    }

    const mono = this.#sample.monoAudio;
    const reduced = this.#sample.reducedMotion;
    const lfoIncTurns = reduced ? 0 : CHOIR_LFO_HZ * this.#invSr;
    const shimmerDepth = t.shimmerDepth;

    if (t.active && t.glintRateHz > 0) {
      this.#glintCooldownSamples -= frames;
      if (this.#glintCooldownSamples <= 0) {
        const u = Math.max(1e-4, this.#nextSigned() * 0.5 + 0.5);
        const intervalS = Math.min(8, Math.max(0.18, -Math.log(u) / t.glintRateHz));
        this.#glintCooldownSamples = Math.floor(intervalS * this.sampleRate);
        const strength = (reduced ? 0.35 : 0.6) * (0.45 + 0.55 * (this.#nextSigned() * 0.5 + 0.5));
        const pan = mono ? 0 : this.#nextSigned() * 0.85;
        const pitchScale = 0.85 + 0.4 * (this.#nextSigned() * 0.5 + 0.5);
        this.triggerCoronaGlint(strength, pan, pitchScale);
      }
    }

    const k = this.#k;
    k.i32[MODAL_I32_MONO] = mono ? 1 : 0;
    k.f32[MODAL_F32_MASTER_TGT] = t.masterGain;
    k.f32[MODAL_F32_MASTER_ALPHA] = this.#alpha;

    for (let offset = 0; offset < frames; offset += AURORA_CHOIR_WASM_MAX_FRAMES) {
      const chunk = Math.min(AURORA_CHOIR_WASM_MAX_FRAMES, frames - offset);
      const blockAlpha = 1 - (1 - this.#alpha) ** chunk;

      this.#smoothChoir += (t.choirLevel - this.#smoothChoir) * blockAlpha;
      this.#smoothWhisper += (t.whisperLevel - this.#smoothWhisper) * blockAlpha;
      this.#smoothRootHz += (t.rootHz - this.#smoothRootHz) * blockAlpha;
      this.#smoothSecondHz += (t.secondHz - this.#smoothSecondHz) * blockAlpha;
      this.#smoothThirdHz += (t.thirdHz - this.#smoothThirdHz) * blockAlpha;
      this.#smoothWhisperHz += (t.whisperHz - this.#smoothWhisperHz) * blockAlpha;
      this.#smoothWhisperQ += (t.whisperQ - this.#smoothWhisperQ) * blockAlpha;

      const [a1, a2, a3] = computeTptSvfCoeffs(
        this.#smoothWhisperHz,
        this.#smoothWhisperQ,
        this.sampleRate,
      );
      k.i32[MODAL_I32_SVF_ENABLE] = this.#smoothWhisper > 1e-6 || t.whisperLevel > 1e-6 ? 1 : 0;
      k.f32[MODAL_F32_NOISE_GAIN_L] = this.#smoothWhisper * 0.25;
      k.f32[MODAL_F32_NOISE_GAIN_R] = this.#smoothWhisper * 0.25;
      k.f32[MODAL_F32_SVF_BP_W] = 1;
      k.f32[MODAL_F32_SVF_A1] = a1;
      k.f32[MODAL_F32_SVF_A2] = a2;
      k.f32[MODAL_F32_SVF_A3] = a3;

      const choirOn = this.#smoothChoir > 1e-6 || t.choirLevel > 1e-6;
      const freqs = [
        this.#smoothRootHz,
        this.#smoothRootHz * 1.003,
        this.#smoothSecondHz,
        this.#smoothThirdHz,
      ] as const;
      const weights = [0.22, 0.14, 0.16, 0.11] as const;
      const pansL = [0.76, 0.62, 0.85, 0.52] as const;
      const pansR = [0.62, 0.76, 0.52, 0.85] as const;
      for (let s = 0; s < 4; s++) {
        k.i32[MODAL_ARR_ACTIVE + s] = choirOn ? -1 : 0;
        k.f32[MODAL_ARR_PHASE_INC + s] = (freqs[s] ?? 220) * this.#invSr;
        k.f32[MODAL_ARR_DECAY_MUL + s] = this.#alpha;
        k.f32[MODAL_ARR_TARGET_AMP + s] = t.choirLevel * (weights[s] ?? 0.15);
        k.f32[MODAL_ARR_PAN_L + s] = pansL[s] ?? Math.SQRT1_2;
        k.f32[MODAL_ARR_PAN_R + s] = pansR[s] ?? Math.SQRT1_2;
        k.f32[MODAL_ARR_SHIMMER_INC + s] = lfoIncTurns;
        k.f32[MODAL_ARR_SHIMMER_DEPTH + s] = shimmerDepth * 0.25;
        k.f32[MODAL_ARR_OVERTONE_RATIO + s] = 2;
        k.f32[MODAL_ARR_OVERTONE_AMP + s] = s === 0 ? 0.18 : 0;
      }

      k.renderBlock(chunk);
      outL.set(k.outL.subarray(0, chunk), offset);
      outR.set(k.outR.subarray(0, chunk), offset);
      const bPeak = k.f32[MODAL_F32_PEAK] ?? 0;
      if (bPeak > this.#peakAbs) this.#peakAbs = bPeak;
    }

    this.#smoothChoir = flushDenormal(
      this.#smoothChoir < 1e-6 && t.choirLevel === 0 ? 0 : this.#smoothChoir,
    );
    this.#smoothWhisper = flushDenormal(
      this.#smoothWhisper < 1e-6 && t.whisperLevel === 0 ? 0 : this.#smoothWhisper,
    );
    this.#smoothMaster = flushDenormal(
      (k.f32[MODAL_F32_MASTER_ENV] ?? 0) < 1e-6 && t.masterGain === 0
        ? 0
        : (k.f32[MODAL_F32_MASTER_ENV] ?? 0),
    );
    k.f32[MODAL_F32_MASTER_ENV] = this.#smoothMaster;
    this.#choirEnv = this.#smoothChoir;
    this.#whisperEnv = this.#smoothWhisper;
  }
}
