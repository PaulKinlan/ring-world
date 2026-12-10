// Zero-asset, zero-allocation stereo procedural spatial landmark, portal & cairn harmonic
// resonance synthesizer (`packages/audio/src/beacon-chimes/`).
import {
  BEACON_CHIMES_MAX_SOURCES,
  BEACON_CHIMES_VACUUM_DENSITY,
  type BeaconChimeParams,
  type BeaconChimeResolvedVoice,
  type BeaconChimesStats,
  computeBeaconChimeVoice,
  emptyBeaconChimeParams,
  mergeBeaconChimeParams,
  sanitizeBeaconChimeParams,
} from './types.ts';
import {
  BEACON_CHIMES_WASM_MAX_FRAMES,
  type BeaconChimesKernelViews,
  createBeaconChimesWasmViews,
  F64_INV_SR,
  F64_MASTER_ENV,
  F64_PEAK_ABS,
  F64_RAMP_ALPHA,
  F64_SAMPLE_RATE,
  F64_TARGET_MASTER,
  F64_TWO_PI_INV_SR,
  I32_MONO,
  I32_REDUCED,
  I32_RNG,
  I32_SILENT_TARGET,
  isBeaconChimesTsFallbackForced,
  VO_F64_BED_AMP,
  VO_F64_CHIME_DECAY,
  VO_F64_CHIME_ENV,
  VO_F64_FREQ_HZ,
  VO_F64_GAIN_L,
  VO_F64_GAIN_R,
  VO_F64_PARTIAL2_AMP,
  VO_F64_PARTIAL2_RATIO,
  VO_F64_PARTIAL3_AMP,
  VO_F64_PARTIAL3_RATIO,
  VO_F64_PHASE1,
  VO_F64_PHASE2,
  VO_F64_PHASE3,
  VO_F64_SHIFT,
  VO_F64_SHIMMER_INC,
  VO_F64_SHIMMER_PHASE,
  VO_F64_TARGET_FREQ_HZ,
  VO_F64_TARGET_GAIN_L,
  VO_F64_TARGET_GAIN_R,
  VO_I32_ACTIVE_TARGET,
  VO_I32_CHIME_COUNTDOWN,
  VO_I32_SHIFT,
} from './wasm/runtime.ts';

const TWO_PI = Math.PI * 2;
const LIMITER_KNEE = 0.68;
const LIMITER_CEIL = 0.9;
const LIMITER_HEADROOM = LIMITER_CEIL - LIMITER_KNEE;

function softLimit(x: number): number {
  if (!Number.isFinite(x)) return 0;
  const ax = Math.abs(x);
  if (ax <= LIMITER_KNEE) return x;
  const excess = (ax - LIMITER_KNEE) / LIMITER_HEADROOM;
  const limited = LIMITER_KNEE + (LIMITER_HEADROOM * excess) / (1 + excess);
  return x < 0 ? -limited : limited;
}

function flushDenormal(x: number): number {
  return x > -1e-24 && x < 1e-24 ? 0 : x;
}

/**
 * Deterministic, zero-allocation 4-voice spatial harmonic chime & resonance DSP engine.
 * Enforces exact `0.0000` airless silence (`airDensity <= 0.02`), smooth 45 ms per-sample
 * exponential ramps (zero zipper noise), constant-power azimuth panning with exact `monoAudio`
 * fold-down, gentle Doppler shift on flybys, WCAG `reducedMotion` calm mode, denormal flush,
 * and C1 soft-knee limiting (`0.68..0.90`).
 */
export class BeaconChimesEngine {
  readonly #sampleRate: number;
  readonly #invSampleRate: number;
  readonly #twoPiInvSr: number;
  readonly #rampAlpha: number;
  readonly #params: BeaconChimeParams;
  readonly #v: BeaconChimesKernelViews;

  #blocks = 0;

  constructor(sampleRate = 48_000, initialParams?: Readonly<Partial<BeaconChimeParams>> | null) {
    this.#sampleRate =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
        ? sampleRate
        : 48_000;
    this.#invSampleRate = 1 / this.#sampleRate;
    this.#twoPiInvSr = TWO_PI * this.#invSampleRate;
    this.#rampAlpha = 1 - Math.exp(-this.#invSampleRate / 0.045);
    this.#params = sanitizeBeaconChimeParams(initialParams, emptyBeaconChimeParams());
    this.#v = createBeaconChimesWasmViews();

    const v = this.#v;
    v.scalF64[F64_SAMPLE_RATE] = this.#sampleRate;
    v.scalF64[F64_INV_SR] = this.#invSampleRate;
    v.scalF64[F64_TWO_PI_INV_SR] = this.#twoPiInvSr;
    v.scalF64[F64_RAMP_ALPHA] = this.#rampAlpha;

    this.reset();
  }

  get params(): Readonly<BeaconChimeParams> {
    return this.#params;
  }

  get usesWasm(): boolean {
    return !isBeaconChimesTsFallbackForced() && this.#v.renderBlock !== null;
  }

  setParams(patch: Readonly<Partial<BeaconChimeParams>> | null | undefined): void {
    const prevSeed = this.#params.seed;
    mergeBeaconChimeParams(this.#params, patch);
    if (this.#params.seed !== prevSeed) {
      this.#v.rngU32[I32_RNG] = this.#params.seed >>> 0;
    }
    this.#syncTargets(false);
  }

  reset(): void {
    const v = this.#v;
    v.rngU32[I32_RNG] = this.#params.seed >>> 0;
    v.scalF64[F64_MASTER_ENV] = 0;
    v.scalF64[F64_PEAK_ABS] = 0;
    this.#blocks = 0;
    for (let i = 0; i < BEACON_CHIMES_MAX_SOURCES; i++) {
      const b32 = i << VO_I32_SHIFT;
      const b64 = i << VO_F64_SHIFT;
      v.slotF64[b64 + VO_F64_GAIN_L] = 0;
      v.slotF64[b64 + VO_F64_GAIN_R] = 0;
      v.slotF64[b64 + VO_F64_FREQ_HZ] = 220;
      v.slotF64[b64 + VO_F64_TARGET_FREQ_HZ] = 220;
      v.slotF64[b64 + VO_F64_PARTIAL2_RATIO] = 2;
      v.slotF64[b64 + VO_F64_PARTIAL3_RATIO] = 3;
      v.slotF64[b64 + VO_F64_PARTIAL2_AMP] = 0.3;
      v.slotF64[b64 + VO_F64_PARTIAL3_AMP] = 0.15;
      v.slotF64[b64 + VO_F64_BED_AMP] = 0.2;
      v.slotF64[b64 + VO_F64_CHIME_DECAY] = 0.9999;
      v.slotF64[b64 + VO_F64_SHIMMER_INC] = 0;
      v.slotF64[b64 + VO_F64_CHIME_ENV] = 0;
      v.slotF64[b64 + VO_F64_PHASE1] = i * 0.71;
      v.slotF64[b64 + VO_F64_PHASE2] = i * 1.13;
      v.slotF64[b64 + VO_F64_PHASE3] = i * 1.97;
      v.slotF64[b64 + VO_F64_SHIMMER_PHASE] = i * 1.57;
      v.slotI32[b32 + VO_I32_CHIME_COUNTDOWN] = 400 + i * 1_600;
    }
    this.#syncTargets(true);
  }

  #nextUniform(): number {
    let x = (this.#v.rngU32[I32_RNG] ?? 0) | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    const next = x >>> 0 || 1;
    this.#v.rngU32[I32_RNG] = next;
    return next / 4_294_967_296;
  }

  #syncTargets(snapFreq: boolean): void {
    const p = this.#params;
    const v = this.#v;
    const silent = p.airDensity <= BEACON_CHIMES_VACUUM_DENSITY || p.gain <= 0;
    for (let i = 0; i < BEACON_CHIMES_MAX_SOURCES; i++) {
      const b32 = i << VO_I32_SHIFT;
      const b64 = i << VO_F64_SHIFT;
      const src = p.sources[i];
      if (silent || !src) {
        v.slotI32[b32 + VO_I32_ACTIVE_TARGET] = 0;
        v.slotF64[b64 + VO_F64_TARGET_GAIN_L] = 0;
        v.slotF64[b64 + VO_F64_TARGET_GAIN_R] = 0;
        continue;
      }
      const resolved: BeaconChimeResolvedVoice = computeBeaconChimeVoice(
        src,
        p.airDensity,
        p.baseRootHz,
        p.reducedMotion,
      );
      v.slotI32[b32 + VO_I32_ACTIVE_TARGET] = resolved.active ? 1 : 0;
      v.slotF64[b64 + VO_F64_TARGET_GAIN_L] = resolved.gainL;
      v.slotF64[b64 + VO_F64_TARGET_GAIN_R] = resolved.gainR;
      v.slotF64[b64 + VO_F64_TARGET_FREQ_HZ] = resolved.rootHz;
      if (
        snapFreq ||
        ((v.slotF64[b64 + VO_F64_GAIN_L] ?? 0) < 1e-5 &&
          (v.slotF64[b64 + VO_F64_GAIN_R] ?? 0) < 1e-5)
      ) {
        v.slotF64[b64 + VO_F64_FREQ_HZ] = resolved.rootHz;
      }
      v.slotF64[b64 + VO_F64_PARTIAL2_RATIO] = resolved.partial2Ratio;
      v.slotF64[b64 + VO_F64_PARTIAL3_RATIO] = resolved.partial3Ratio;
      v.slotF64[b64 + VO_F64_PARTIAL2_AMP] = resolved.partial2Amp;
      v.slotF64[b64 + VO_F64_PARTIAL3_AMP] = resolved.partial3Amp;
      v.slotF64[b64 + VO_F64_BED_AMP] = resolved.bedAmp;
      v.slotF64[b64 + VO_F64_CHIME_DECAY] = Math.exp(
        -this.#invSampleRate / Math.max(0.2, resolved.chimeDecayS),
      );
      v.slotF64[b64 + VO_F64_SHIMMER_INC] = TWO_PI * resolved.shimmerRateHz * this.#invSampleRate;
    }
  }

  /** Renders one stereo audio quantum (typically 128 frames) into `outL`/`outR` with zero allocations. */
  processBlock(outL: Float32Array, outR: Float32Array): void {
    const frames = Math.min(outL.length, outR.length);
    if (frames <= 0) return;
    this.#blocks++;

    const v = this.#v;
    const p = this.#params;
    const silentTarget = p.airDensity <= BEACON_CHIMES_VACUUM_DENSITY || p.gain <= 0;
    const targetMaster = silentTarget ? 0 : p.gain * 0.42;
    const masterEnv = v.scalF64[F64_MASTER_ENV] ?? 0;

    let anyLive = targetMaster > 0;
    if (!anyLive && masterEnv > 1e-6) anyLive = true;
    let anySlotActive = false;
    for (let s = 0; s < BEACON_CHIMES_MAX_SOURCES; s++) {
      const b32 = s << VO_I32_SHIFT;
      const b64 = s << VO_F64_SHIFT;
      if (
        (v.slotI32[b32 + VO_I32_ACTIVE_TARGET] ?? 0) === 1 ||
        (v.slotF64[b64 + VO_F64_GAIN_L] ?? 0) > 1e-6 ||
        (v.slotF64[b64 + VO_F64_GAIN_R] ?? 0) > 1e-6 ||
        (v.slotF64[b64 + VO_F64_CHIME_ENV] ?? 0) > 1e-6
      ) {
        anySlotActive = true;
        break;
      }
    }

    // Fast-path exact 0.0000 silence when airless, muted, or all sources off and settled.
    if ((!anyLive || !anySlotActive) && masterEnv <= 1e-6) {
      v.scalF64[F64_MASTER_ENV] = 0;
      for (let s = 0; s < BEACON_CHIMES_MAX_SOURCES; s++) {
        const b64 = s << VO_F64_SHIFT;
        v.slotF64[b64 + VO_F64_GAIN_L] = 0;
        v.slotF64[b64 + VO_F64_GAIN_R] = 0;
        v.slotF64[b64 + VO_F64_CHIME_ENV] = 0;
      }
      outL.fill(0, 0, frames);
      outR.fill(0, 0, frames);
      return;
    }

    const mono = p.monoAudio;
    const reduced = p.reducedMotion;

    v.scalI32[I32_SILENT_TARGET] = silentTarget ? 1 : 0;
    v.scalI32[I32_MONO] = mono ? 1 : 0;
    v.scalI32[I32_REDUCED] = reduced ? 1 : 0;
    v.scalF64[F64_TARGET_MASTER] = targetMaster;

    const useWasm = !isBeaconChimesTsFallbackForced() && v.renderBlock !== null;
    for (let offset = 0; offset < frames; offset += BEACON_CHIMES_WASM_MAX_FRAMES) {
      const chunk = Math.min(BEACON_CHIMES_WASM_MAX_FRAMES, frames - offset);
      if (useWasm && v.renderBlock) {
        v.renderBlock(chunk);
        v.copyOutputs(outL, outR, offset, chunk);
      } else {
        this.#processChunkTs(outL, outR, offset, chunk, silentTarget, targetMaster, mono, reduced);
      }
    }
  }

  /** Pure-TypeScript per-sample fallback used when `WebAssembly` is missing or disallowed. */
  #processChunkTs(
    outL: Float32Array,
    outR: Float32Array,
    offset: number,
    chunk: number,
    silentTarget: boolean,
    targetMaster: number,
    mono: boolean,
    reduced: boolean,
  ): void {
    const v = this.#v;
    const rampAlpha = this.#rampAlpha;
    const twoPiInvSr = this.#twoPiInvSr;
    const end = offset + chunk;

    for (let i = offset; i < end; i++) {
      outL[i] = 0;
      outR[i] = 0;
    }

    for (let s = 0; s < BEACON_CHIMES_MAX_SOURCES; s++) {
      const b32 = s << VO_I32_SHIFT;
      const b64 = s << VO_F64_SHIFT;
      const activeTarget = (v.slotI32[b32 + VO_I32_ACTIVE_TARGET] ?? 0) === 1;
      let gL = v.slotF64[b64 + VO_F64_GAIN_L] ?? 0;
      let gR = v.slotF64[b64 + VO_F64_GAIN_R] ?? 0;
      let chimeEnv = v.slotF64[b64 + VO_F64_CHIME_ENV] ?? 0;

      if (!activeTarget && gL <= 1e-6 && gR <= 1e-6 && chimeEnv <= 1e-6) {
        v.slotF64[b64 + VO_F64_GAIN_L] = 0;
        v.slotF64[b64 + VO_F64_GAIN_R] = 0;
        v.slotF64[b64 + VO_F64_CHIME_ENV] = 0;
        continue;
      }

      const tGL = silentTarget ? 0 : (v.slotF64[b64 + VO_F64_TARGET_GAIN_L] ?? 0);
      const tGR = silentTarget ? 0 : (v.slotF64[b64 + VO_F64_TARGET_GAIN_R] ?? 0);
      const tFreq = v.slotF64[b64 + VO_F64_TARGET_FREQ_HZ] ?? 220;
      const r2 = v.slotF64[b64 + VO_F64_PARTIAL2_RATIO] ?? 2;
      const r3 = v.slotF64[b64 + VO_F64_PARTIAL3_RATIO] ?? 3;
      const a2 = v.slotF64[b64 + VO_F64_PARTIAL2_AMP] ?? 0.3;
      const a3 = v.slotF64[b64 + VO_F64_PARTIAL3_AMP] ?? 0.15;
      const bedAmp = v.slotF64[b64 + VO_F64_BED_AMP] ?? 0.2;
      const decay = v.slotF64[b64 + VO_F64_CHIME_DECAY] ?? 0.9999;
      const shimInc = v.slotF64[b64 + VO_F64_SHIMMER_INC] ?? 0;

      let freq = v.slotF64[b64 + VO_F64_FREQ_HZ] ?? 220;
      let ph1 = v.slotF64[b64 + VO_F64_PHASE1] ?? 0;
      let ph2 = v.slotF64[b64 + VO_F64_PHASE2] ?? 0;
      let ph3 = v.slotF64[b64 + VO_F64_PHASE3] ?? 0;
      let shimPh = v.slotF64[b64 + VO_F64_SHIMMER_PHASE] ?? 0;
      let countdown = v.slotI32[b32 + VO_I32_CHIME_COUNTDOWN] ?? 0;

      for (let i = offset; i < end; i++) {
        gL += (tGL - gL) * rampAlpha;
        gR += (tGR - gR) * rampAlpha;
        freq += (tFreq - freq) * rampAlpha;

        if (activeTarget && !silentTarget) {
          countdown--;
          if (countdown <= 0) {
            chimeEnv = reduced ? 0.45 : 0.78;
            const minGapS = reduced ? 2.4 : 1.1;
            const spanS = reduced ? 2.8 : 1.8;
            countdown = Math.floor((minGapS + this.#nextUniform() * spanS) * this.#sampleRate);
          }
        }

        const inc = freq * twoPiInvSr;
        ph1 += inc;
        if (ph1 >= TWO_PI) ph1 -= TWO_PI;
        ph2 += inc * r2;
        if (ph2 >= TWO_PI) ph2 -= TWO_PI;
        ph3 += inc * r3;
        if (ph3 >= TWO_PI) ph3 -= TWO_PI;

        shimPh += shimInc;
        if (shimPh >= TWO_PI) shimPh -= TWO_PI;

        const shimmerMod = reduced ? 0.85 : 0.72 + 0.28 * Math.sin(shimPh);
        const s1 = Math.sin(ph1);
        const s2 = Math.sin(ph2) * a2;
        const s3 = Math.sin(ph3) * a3;

        const bedSig = (s1 + s2 * 0.55) * bedAmp * shimmerMod;
        const chimeSig = (s1 + s2 + s3 * (0.4 + 0.6 * chimeEnv)) * chimeEnv * 0.55;
        const voiceSig = bedSig + chimeSig;

        chimeEnv *= decay;

        outL[i] = (outL[i] ?? 0) + voiceSig * gL;
        outR[i] = (outR[i] ?? 0) + voiceSig * gR;
      }

      v.slotF64[b64 + VO_F64_GAIN_L] = flushDenormal(gL);
      v.slotF64[b64 + VO_F64_GAIN_R] = flushDenormal(gR);
      v.slotF64[b64 + VO_F64_FREQ_HZ] = freq;
      v.slotF64[b64 + VO_F64_PHASE1] = ph1;
      v.slotF64[b64 + VO_F64_PHASE2] = ph2;
      v.slotF64[b64 + VO_F64_PHASE3] = ph3;
      v.slotF64[b64 + VO_F64_SHIMMER_PHASE] = shimPh;
      v.slotF64[b64 + VO_F64_CHIME_ENV] = flushDenormal(chimeEnv < 1e-6 ? 0 : chimeEnv);
      v.slotI32[b32 + VO_I32_CHIME_COUNTDOWN] = countdown;
    }

    let master = v.scalF64[F64_MASTER_ENV] ?? 0;
    let blockPeak = 0;
    for (let i = offset; i < end; i++) {
      master += (targetMaster - master) * rampAlpha;
      let l = (outL[i] ?? 0) * master;
      let r = (outR[i] ?? 0) * master;
      if (mono) {
        const m = 0.5 * (l + r);
        l = m;
        r = m;
      }
      l = softLimit(l);
      r = softLimit(r);
      outL[i] = l;
      outR[i] = r;
      const a = Math.max(Math.abs(l), Math.abs(r));
      if (a > blockPeak) blockPeak = a;
    }
    v.scalF64[F64_MASTER_ENV] = flushDenormal(master < 1e-6 && targetMaster === 0 ? 0 : master);
    if (blockPeak > (v.scalF64[F64_PEAK_ABS] ?? 0)) v.scalF64[F64_PEAK_ABS] = blockPeak;
  }

  getStats(): BeaconChimesStats {
    const v = this.#v;
    let activeSources = 0;
    let ringingChimes = 0;
    for (let i = 0; i < BEACON_CHIMES_MAX_SOURCES; i++) {
      const b32 = i << VO_I32_SHIFT;
      const b64 = i << VO_F64_SHIFT;
      if (
        (v.slotI32[b32 + VO_I32_ACTIVE_TARGET] ?? 0) === 1 ||
        (v.slotF64[b64 + VO_F64_GAIN_L] ?? 0) > 1e-4 ||
        (v.slotF64[b64 + VO_F64_GAIN_R] ?? 0) > 1e-4
      ) {
        activeSources++;
      }
      if ((v.slotF64[b64 + VO_F64_CHIME_ENV] ?? 0) > 0.02) ringingChimes++;
    }
    return {
      blocks: this.#blocks,
      activeSources,
      ringingChimes,
      peakAbs: v.scalF64[F64_PEAK_ABS] ?? 0,
    };
  }
}
