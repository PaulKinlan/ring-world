// Zero-asset, zero-allocation stereo procedural spatial landmark, portal & cairn harmonic
// resonance synthesizer (`packages/audio/src/beacon-chimes/`), backed by shared `dsp-wasm/modal-simd`.

import { flushDenormal, nextXorshift32 } from '../dsp-wasm/dsp-shared.ts';
import {
  MODAL_ARR_ACTIVE,
  MODAL_ARR_DECAY_MUL,
  MODAL_ARR_DELAY,
  MODAL_ARR_ENV,
  MODAL_ARR_OVERTONE_AMP,
  MODAL_ARR_OVERTONE_RATIO,
  MODAL_ARR_PAN_L,
  MODAL_ARR_PAN_R,
  MODAL_ARR_PHASE,
  MODAL_ARR_PHASE_INC,
  MODAL_ARR_SHIMMER_DEPTH,
  MODAL_ARR_SHIMMER_INC,
  MODAL_ARR_SHIMMER_PHASE,
  MODAL_ARR_TARGET_AMP,
  MODAL_F32_CEIL,
  MODAL_F32_KNEE,
  MODAL_F32_MASTER_ALPHA,
  MODAL_F32_MASTER_ENV,
  MODAL_F32_MASTER_TGT,
  MODAL_F32_PEAK,
  MODAL_I32_MONO,
  MODAL_I32_QUAD_COUNT,
  type ModalSimdInstance,
} from '../dsp-wasm/modal-simd/index.ts';
import {
  BEACON_CHIMES_MAX_SOURCES,
  BEACON_CHIMES_VACUUM_DENSITY,
  type BeaconChimeParams,
  type BeaconChimesStats,
  computeBeaconChimeVoice,
  emptyBeaconChimeParams,
  mergeBeaconChimeParams,
  sanitizeBeaconChimeParams,
} from './types.ts';
import {
  BEACON_CHIMES_WASM_MAX_FRAMES,
  createBeaconChimesSimdViews,
  isBeaconChimesTsFallbackForced,
} from './wasm/runtime.ts';

interface SlotState {
  activeTarget: boolean;
  countdown: number;
  gainL: number;
  gainR: number;
  targetGainL: number;
  targetGainR: number;
  freqHz: number;
  targetFreqHz: number;
  partial2Ratio: number;
  partial3Ratio: number;
  partial2Amp: number;
  partial3Amp: number;
  bedAmp: number;
  chimeDecay: number;
  shimmerIncTurns: number;
}

function makeSlot(i: number): SlotState {
  return {
    activeTarget: false,
    countdown: 400 + i * 1_600,
    gainL: 0,
    gainR: 0,
    targetGainL: 0,
    targetGainR: 0,
    freqHz: 220,
    targetFreqHz: 220,
    partial2Ratio: 2,
    partial3Ratio: 3,
    partial2Amp: 0.3,
    partial3Amp: 0.15,
    bedAmp: 0.2,
    chimeDecay: 0.9999,
    shimmerIncTurns: 0,
  };
}

export class BeaconChimesEngine {
  readonly #sampleRate: number;
  readonly #invSampleRate: number;
  readonly #rampAlpha: number;
  readonly #params: BeaconChimeParams;
  readonly #k: ModalSimdInstance;
  readonly #slots: readonly SlotState[];

  #rng = 1;
  #masterEnv = 0;
  #peakAbs = 0;
  #blocks = 0;

  constructor(sampleRate = 48_000, initialParams?: Readonly<Partial<BeaconChimeParams>> | null) {
    this.#sampleRate =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
        ? sampleRate
        : 48_000;
    this.#invSampleRate = 1 / this.#sampleRate;
    this.#rampAlpha = 1 - Math.exp(-this.#invSampleRate / 0.045);
    this.#params = sanitizeBeaconChimeParams(initialParams, emptyBeaconChimeParams());
    this.#k = createBeaconChimesSimdViews();
    this.#slots = [makeSlot(0), makeSlot(1), makeSlot(2), makeSlot(3)];
    this.reset();
  }

  get params(): Readonly<BeaconChimeParams> {
    return this.#params;
  }

  get usesWasm(): boolean {
    return !isBeaconChimesTsFallbackForced() && this.#k.usingWasm;
  }

  setParams(patch: Readonly<Partial<BeaconChimeParams>> | null | undefined): void {
    const prevSeed = this.#params.seed;
    mergeBeaconChimeParams(this.#params, patch);
    if (this.#params.seed !== prevSeed) {
      this.#rng = this.#params.seed >>> 0 || 1;
    }
    this.#syncTargets(false);
  }

  reset(): void {
    this.#rng = this.#params.seed >>> 0 || 1;
    this.#masterEnv = 0;
    this.#peakAbs = 0;
    this.#blocks = 0;
    this.#k.reset();
    this.#k.i32[MODAL_I32_QUAD_COUNT] = 4;
    this.#k.f32[MODAL_F32_KNEE] = 0.68;
    this.#k.f32[MODAL_F32_CEIL] = 0.9;
    this.#k.f32[MODAL_F32_MASTER_ENV] = 0;
    this.#k.f32[MODAL_F32_MASTER_ALPHA] = this.#rampAlpha;

    for (let i = 0; i < BEACON_CHIMES_MAX_SOURCES; i++) {
      const s = this.#slots[i]!;
      s.activeTarget = false;
      s.gainL = 0;
      s.gainR = 0;
      s.targetGainL = 0;
      s.targetGainR = 0;
      s.freqHz = 220;
      s.targetFreqHz = 220;
      s.partial2Ratio = 2;
      s.partial3Ratio = 3;
      s.partial2Amp = 0.3;
      s.partial3Amp = 0.15;
      s.bedAmp = 0.2;
      s.chimeDecay = 0.9999;
      s.shimmerIncTurns = 0;
      s.countdown = 400 + i * 1_600;
      const pTurns = (i * 0.71) / (Math.PI * 2);
      const sTurns = (i * 1.57) / (Math.PI * 2);
      this.#k.setSlot(i, {
        active: false,
        phaseTurns: pTurns,
        shimmerPhaseTurns: sTurns,
        targetAmp: 0,
      });
      this.#k.setSlot(4 + i, {
        active: false,
        phaseTurns: pTurns * 1.5,
        shimmerPhaseTurns: sTurns,
        targetAmp: 0,
      });
      this.#k.setSlot(8 + i, { active: false, phaseTurns: pTurns, targetAmp: -1 });
      this.#k.setSlot(12 + i, { active: false, phaseTurns: pTurns * 1.5, targetAmp: -1 });
    }
    this.#syncTargets(true);
  }

  #nextUniform(): number {
    this.#rng = nextXorshift32(this.#rng);
    return this.#rng / 4_294_967_296;
  }

  #syncTargets(snapFreq: boolean): void {
    const p = this.#params;
    const silent = p.airDensity <= BEACON_CHIMES_VACUUM_DENSITY || p.gain <= 0;
    for (let i = 0; i < BEACON_CHIMES_MAX_SOURCES; i++) {
      const s = this.#slots[i]!;
      const src = p.sources[i];
      if (silent || !src) {
        s.activeTarget = false;
        s.targetGainL = 0;
        s.targetGainR = 0;
        continue;
      }
      const resolved = computeBeaconChimeVoice(src, p.airDensity, p.baseRootHz, p.reducedMotion);
      s.activeTarget = resolved.active;
      s.targetGainL = resolved.gainL;
      s.targetGainR = resolved.gainR;
      s.targetFreqHz = resolved.rootHz;
      if (snapFreq || (s.gainL < 1e-5 && s.gainR < 1e-5)) {
        s.freqHz = resolved.rootHz;
      }
      s.partial2Ratio = resolved.partial2Ratio;
      s.partial3Ratio = resolved.partial3Ratio;
      s.partial2Amp = resolved.partial2Amp;
      s.partial3Amp = resolved.partial3Amp;
      s.bedAmp = resolved.bedAmp;
      s.chimeDecay = Math.exp(-this.#invSampleRate / Math.max(0.2, resolved.chimeDecayS));
      s.shimmerIncTurns = resolved.shimmerRateHz * this.#invSampleRate;
    }
  }

  processBlock(outL: Float32Array, outR: Float32Array): void {
    const frames = Math.min(outL.length, outR.length);
    if (frames <= 0) return;
    this.#blocks++;

    const p = this.#params;
    const k = this.#k;
    const silentTarget = p.airDensity <= BEACON_CHIMES_VACUUM_DENSITY || p.gain <= 0;
    const targetMaster = silentTarget ? 0 : p.gain * 0.42;

    let anySlotActive = false;
    for (let i = 0; i < BEACON_CHIMES_MAX_SOURCES; i++) {
      const s = this.#slots[i]!;
      const cEnv = Math.max(k.f32[MODAL_ARR_ENV + 8 + i] ?? 0, k.f32[MODAL_ARR_ENV + 12 + i] ?? 0);
      if (s.activeTarget || s.gainL > 1e-6 || s.gainR > 1e-6 || cEnv > 1e-6) {
        anySlotActive = true;
        break;
      }
    }

    if ((targetMaster <= 0 || !anySlotActive) && this.#masterEnv <= 1e-6) {
      this.#masterEnv = 0;
      k.f32[MODAL_F32_MASTER_ENV] = 0;
      for (let i = 0; i < BEACON_CHIMES_MAX_SOURCES; i++) {
        const s = this.#slots[i]!;
        s.gainL = 0;
        s.gainR = 0;
        k.i32[MODAL_ARR_ACTIVE + i] = 0;
        k.i32[MODAL_ARR_ACTIVE + 4 + i] = 0;
        k.i32[MODAL_ARR_ACTIVE + 8 + i] = 0;
        k.i32[MODAL_ARR_ACTIVE + 12 + i] = 0;
        k.f32[MODAL_ARR_ENV + i] = 0;
        k.f32[MODAL_ARR_ENV + 4 + i] = 0;
        k.f32[MODAL_ARR_ENV + 8 + i] = 0;
        k.f32[MODAL_ARR_ENV + 12 + i] = 0;
      }
      outL.fill(0, 0, frames);
      outR.fill(0, 0, frames);
      return;
    }

    k.i32[MODAL_I32_MONO] = p.monoAudio ? 1 : 0;
    k.f32[MODAL_F32_MASTER_TGT] = targetMaster;
    const reduced = p.reducedMotion;

    for (let offset = 0; offset < frames; offset += BEACON_CHIMES_WASM_MAX_FRAMES) {
      const chunk = Math.min(BEACON_CHIMES_WASM_MAX_FRAMES, frames - offset);
      const blockAlpha = 1 - (1 - this.#rampAlpha) ** chunk;

      for (let i = 0; i < BEACON_CHIMES_MAX_SOURCES; i++) {
        const s = this.#slots[i]!;
        const tGL = silentTarget ? 0 : s.targetGainL;
        const tGR = silentTarget ? 0 : s.targetGainR;
        s.gainL = flushDenormal(s.gainL + (tGL - s.gainL) * blockAlpha);
        s.gainR = flushDenormal(s.gainR + (tGR - s.gainR) * blockAlpha);
        s.freqHz = s.freqHz + (s.targetFreqHz - s.freqHz) * blockAlpha;

        const cEnv = k.f32[MODAL_ARR_ENV + 8 + i] ?? 0;
        const bedOn = s.activeTarget || s.gainL > 1e-6 || s.gainR > 1e-6;
        const inc = s.freqHz * this.#invSampleRate;
        const bedTgt = bedOn && !silentTarget ? s.bedAmp * (reduced ? 0.85 : 0.72) : 0;
        const shimDep = reduced ? 0 : 0.28 / 0.72;

        // Quad 0: continuous harmonic bed (fundamental + 0.55 * partial2)
        k.i32[MODAL_ARR_ACTIVE + i] = bedOn ? -1 : 0;
        k.f32[MODAL_ARR_PHASE_INC + i] = inc;
        k.f32[MODAL_ARR_DECAY_MUL + i] = this.#rampAlpha;
        k.f32[MODAL_ARR_TARGET_AMP + i] = bedTgt;
        k.f32[MODAL_ARR_PAN_L + i] = s.gainL;
        k.f32[MODAL_ARR_PAN_R + i] = s.gainR;
        k.f32[MODAL_ARR_SHIMMER_INC + i] = s.shimmerIncTurns;
        k.f32[MODAL_ARR_SHIMMER_DEPTH + i] = shimDep;
        k.f32[MODAL_ARR_OVERTONE_RATIO + i] = s.partial2Ratio;
        k.f32[MODAL_ARR_OVERTONE_AMP + i] = 0.55 * s.partial2Amp;

        // Quad 1: continuous partial 3 bed
        k.i32[MODAL_ARR_ACTIVE + 4 + i] = bedOn && s.partial3Amp > 0 ? -1 : 0;
        k.f32[MODAL_ARR_PHASE_INC + 4 + i] = inc * s.partial3Ratio;
        k.f32[MODAL_ARR_DECAY_MUL + 4 + i] = this.#rampAlpha;
        k.f32[MODAL_ARR_TARGET_AMP + 4 + i] = bedTgt * s.partial3Amp;
        k.f32[MODAL_ARR_PAN_L + 4 + i] = s.gainL;
        k.f32[MODAL_ARR_PAN_R + 4 + i] = s.gainR;
        k.f32[MODAL_ARR_SHIMMER_INC + 4 + i] = s.shimmerIncTurns;
        k.f32[MODAL_ARR_SHIMMER_DEPTH + 4 + i] = shimDep;

        // Quad 2 & 3: decaying crystalline chimes
        if (s.activeTarget && !silentTarget) {
          s.countdown -= chunk;
          if (s.countdown <= 0) {
            const delay = Math.max(0, Math.min(chunk - 1, s.countdown + chunk));
            const amp = reduced ? 0.45 : 0.78;
            const minGapS = reduced ? 2.4 : 1.1;
            const spanS = reduced ? 2.8 : 1.8;
            s.countdown = Math.floor((minGapS + this.#nextUniform() * spanS) * this.#sampleRate);
            const ph = k.f32[MODAL_ARR_PHASE + i] ?? 0;
            k.setSlot(8 + i, {
              active: true,
              delaySamples: delay,
              phaseTurns: ph,
              phaseIncTurns: inc,
              env: amp * 0.55,
              decayMul: s.chimeDecay,
              targetAmp: -1,
              panL: s.gainL,
              panR: s.gainR,
              overtoneRatio: s.partial2Ratio,
              overtoneAmp: s.partial2Amp,
            });
            k.setSlot(12 + i, {
              active: true,
              delaySamples: delay,
              phaseTurns: ph * s.partial3Ratio,
              phaseIncTurns: inc * s.partial3Ratio,
              env: amp * 0.55 * s.partial3Amp * 0.7,
              decayMul: s.chimeDecay,
              targetAmp: -1,
              panL: s.gainL,
              panR: s.gainR,
            });
          } else if (cEnv > 1e-6) {
            k.f32[MODAL_ARR_PAN_L + 8 + i] = s.gainL;
            k.f32[MODAL_ARR_PAN_R + 8 + i] = s.gainR;
            k.f32[MODAL_ARR_PAN_L + 12 + i] = s.gainL;
            k.f32[MODAL_ARR_PAN_R + 12 + i] = s.gainR;
          }
        } else if (cEnv > 1e-6) {
          k.f32[MODAL_ARR_PAN_L + 8 + i] = s.gainL;
          k.f32[MODAL_ARR_PAN_R + 8 + i] = s.gainR;
          k.f32[MODAL_ARR_PAN_L + 12 + i] = s.gainL;
          k.f32[MODAL_ARR_PAN_R + 12 + i] = s.gainR;
        }
      }

      k.renderBlock(chunk);
      outL.set(k.outL.subarray(0, chunk), offset);
      outR.set(k.outR.subarray(0, chunk), offset);
      const bPeak = k.f32[MODAL_F32_PEAK] ?? 0;
      if (bPeak > this.#peakAbs) this.#peakAbs = bPeak;
    }
    this.#masterEnv = flushDenormal(
      (k.f32[MODAL_F32_MASTER_ENV] ?? 0) < 1e-6 && targetMaster === 0
        ? 0
        : (k.f32[MODAL_F32_MASTER_ENV] ?? 0),
    );
    k.f32[MODAL_F32_MASTER_ENV] = this.#masterEnv;
  }

  getStats(): BeaconChimesStats {
    let activeSources = 0;
    let ringingChimes = 0;
    for (let i = 0; i < BEACON_CHIMES_MAX_SOURCES; i++) {
      const s = this.#slots[i]!;
      if (s.activeTarget || s.gainL > 1e-4 || s.gainR > 1e-4) {
        activeSources++;
      }
      if ((this.#k.f32[MODAL_ARR_ENV + 8 + i] ?? 0) > 0.01) {
        ringingChimes++;
      }
    }
    return {
      blocks: this.#blocks,
      activeSources,
      ringingChimes,
      peakAbs: this.#peakAbs,
    };
  }
}
