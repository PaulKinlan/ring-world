// Zero-allocation procedural modal wind-chime DSP voice (`docs/tasks/physical-artifacts.md`, #194).
// Uses shared Fixed-Width v128 SIMD (`modal-simd`) with transparent pure-TS mirror fallback.
import { nextXorshift32 } from '../dsp-wasm/dsp-shared.ts';
import {
  MODAL_ARR_ACTIVE,
  MODAL_ARR_DECAY_MUL,
  MODAL_ARR_ENV,
  MODAL_ARR_OVERTONE_AMP,
  MODAL_ARR_OVERTONE_RATIO,
  MODAL_ARR_PAN_L,
  MODAL_ARR_PAN_R,
  MODAL_ARR_PHASE,
  MODAL_ARR_PHASE_INC,
  MODAL_F32_CEIL,
  MODAL_F32_KNEE,
  MODAL_F32_MASTER_ALPHA,
  MODAL_F32_MASTER_ENV,
  MODAL_F32_MASTER_TGT,
  MODAL_F32_PEAK,
  MODAL_I32_MONO,
  MODAL_I32_QUAD_COUNT,
} from '../dsp-wasm/modal-simd/index.ts';
import { clampFinite, flushDenormal, safeSampleRate } from '../soundscape/dsp.ts';
import {
  CHIME_TUBE_COUNT,
  type ChimeParams,
  computeChimeTargets,
  emptyChimeParams,
  emptyChimeTargets,
  fillScaleFrequenciesHz,
  sanitizeChimeParams,
} from './params.ts';
import {
  CHIME_WASM_CHUNK_FRAMES,
  createChimeModalInstance,
  type ModalSimdInstance,
} from './wasm/index.ts';

const TUBE_PAN_SPREAD = [-0.28, -0.14, 0, 0.14, 0.28] as const;
const GAIN_SMOOTH_S = 0.08;
const SILENCE_EPS = 1e-6;

/** Allocation-free 5-tube modal wind-chime synthesizer (`ChimeVoice`). */
export class ChimeVoice {
  readonly sampleRate: number;
  readonly seed: number;
  frames = 0;
  chimeLevel = 0;

  readonly #gainAlpha: number;
  readonly #sanitized: ChimeParams = emptyChimeParams();
  readonly #targets = emptyChimeTargets();
  #rng = 1;
  readonly #freqHz = new Float64Array(CHIME_TUBE_COUNT);
  readonly #panL = new Float32Array(CHIME_TUBE_COUNT);
  readonly #panR = new Float32Array(CHIME_TUBE_COUNT);
  readonly #modal: ModalSimdInstance;

  #lastScaleId = -1;
  #lastSeed = -1;
  #lastMaterialId = -1;
  #lastPan = Number.NaN;
  #lastMono: boolean | null = null;
  #nextStrikeSamples = 0;
  #decayMul = 0.9999;
  #overtoneDecayMul = 0.9995;

  constructor(sampleRate: number, initialParams?: Readonly<Partial<ChimeParams>>) {
    this.sampleRate = safeSampleRate(sampleRate);
    this.#gainAlpha = 1 - Math.exp(-1 / (GAIN_SMOOTH_S * this.sampleRate));
    if (initialParams) {
      sanitizeChimeParams(initialParams, this.#sanitized);
    }
    this.seed = this.#sanitized.seed;
    this.#rng = this.seed || 1;
    this.#modal = createChimeModalInstance();
    this.reset();
    if (initialParams) {
      this.#syncGeometry(this.#sanitized);
    }
  }

  #nextUnit(): number {
    this.#rng = nextXorshift32(this.#rng);
    return (this.#rng >>> 0) / 4_294_967_296;
  }

  paramsSnapshot(): Readonly<ChimeParams> {
    return { ...this.#sanitized };
  }

  reset(): void {
    this.frames = 0;
    this.chimeLevel = 0;
    this.#rng = this.seed || 1;
    this.#nextStrikeSamples = 0;
    this.#lastScaleId = -1;
    this.#lastSeed = -1;
    this.#lastMaterialId = -1;
    this.#lastPan = Number.NaN;
    this.#lastMono = null;

    this.#modal.reset();
    // Configure 3 quads (slots 0..4 fundamentals, 5..9 faster-decaying overtones) + exact 0.5*x/(0.5+|x|) clipper.
    this.#modal.i32[MODAL_I32_QUAD_COUNT] = 3;
    this.#modal.f32[MODAL_F32_KNEE] = 0;
    this.#modal.f32[MODAL_F32_CEIL] = 0.5;
    this.#modal.f32[MODAL_F32_MASTER_ALPHA] = this.#gainAlpha;
    this.#modal.f32[MODAL_F32_MASTER_ENV] = 0;
    this.#modal.f32[MODAL_F32_MASTER_TGT] = 0;
  }

  #syncGeometry(params: ChimeParams, effMono = params.mono): void {
    computeChimeTargets(params, this.#targets);
    const t = this.#targets;

    if (t.scaleId !== this.#lastScaleId || t.seed !== this.#lastSeed) {
      this.#lastScaleId = t.scaleId;
      this.#lastSeed = t.seed;
      fillScaleFrequenciesHz(t.scaleId, t.seed, this.#freqHz);
      for (let k = 0; k < CHIME_TUBE_COUNT; k++) {
        const f = this.#freqHz[k] ?? 440;
        this.#modal.f32[MODAL_ARR_PHASE_INC + k] = f / this.sampleRate;
        this.#modal.f32[MODAL_ARR_PHASE_INC + 5 + k] = (f * t.overtoneRatio) / this.sampleRate;
      }
    }

    if (t.materialId !== this.#lastMaterialId) {
      this.#lastMaterialId = t.materialId;
      this.#decayMul = Math.exp(-1 / (Math.max(0.05, t.decayS) * this.sampleRate));
      this.#overtoneDecayMul = Math.exp(-1 / (Math.max(0.03, t.decayS * 0.42) * this.sampleRate));
      for (let k = 0; k < CHIME_TUBE_COUNT; k++) {
        const f = this.#freqHz[k] ?? 440;
        this.#modal.f32[MODAL_ARR_PHASE_INC + 5 + k] = (f * t.overtoneRatio) / this.sampleRate;
        this.#modal.f32[MODAL_ARR_DECAY_MUL + k] = this.#decayMul;
        this.#modal.f32[MODAL_ARR_DECAY_MUL + 5 + k] = this.#overtoneDecayMul;
      }
    }

    if (t.pan !== this.#lastPan || effMono !== this.#lastMono) {
      this.#lastPan = t.pan;
      this.#lastMono = effMono;
      const spreadScale = effMono ? 0 : 1 - Math.abs(t.pan);
      for (let k = 0; k < CHIME_TUBE_COUNT; k++) {
        const p = effMono
          ? 0
          : clampFinite(t.pan + (TUBE_PAN_SPREAD[k] ?? 0) * spreadScale, -1, 1, 0);
        const angle = (p + 1) * (Math.PI * 0.25);
        const rawL = Math.cos(angle);
        const rawR = Math.sin(angle);
        const pL = rawL < 1e-7 ? 0 : rawL;
        const pR = rawR < 1e-7 ? 0 : rawR;
        this.#panL[k] = pL;
        this.#panR[k] = pR;
        this.#modal.f32[MODAL_ARR_PAN_L + k] = pL;
        this.#modal.f32[MODAL_ARR_PAN_R + k] = pR;
        this.#modal.f32[MODAL_ARR_PAN_L + 5 + k] = pL;
        this.#modal.f32[MODAL_ARR_PAN_R + 5 + k] = pR;
      }
    }
  }

  #triggerStrike(strikeDrive: number, attackMix: number, overtoneMix: number): void {
    const tube = Math.floor(this.#nextUnit() * CHIME_TUBE_COUNT) % CHIME_TUBE_COUNT;
    const vel = (0.12 + 0.16 * this.#nextUnit()) * strikeDrive * attackMix;
    const overVel = vel * overtoneMix;

    const m = this.#modal;
    const fHz = this.#freqHz[tube] ?? 440;
    const inc = fHz / this.sampleRate;
    const overInc = (fHz * this.#targets.overtoneRatio) / this.sampleRate;

    const fundPrev = m.i32[MODAL_ARR_ACTIVE + tube] !== 0 ? (m.f32[MODAL_ARR_ENV + tube] ?? 0) : 0;
    m.setSlot(tube, {
      active: true,
      phaseTurns: fundPrev > SILENCE_EPS ? (m.f32[MODAL_ARR_PHASE + tube] ?? inc) : inc,
      phaseIncTurns: inc,
      env: Math.min(0.85, fundPrev + vel),
      decayMul: this.#decayMul,
      panL: this.#panL[tube] ?? Math.SQRT1_2,
      panR: this.#panR[tube] ?? Math.SQRT1_2,
      attackSamples: 1,
      overtoneRatio: 0,
      overtoneAmp: 0,
    });
    m.f32[MODAL_ARR_OVERTONE_RATIO + tube] = 0;
    m.f32[MODAL_ARR_OVERTONE_AMP + tube] = 0;

    if (overVel > SILENCE_EPS) {
      const ovSlot = 5 + tube;
      const ovPrev =
        m.i32[MODAL_ARR_ACTIVE + ovSlot] !== 0 ? (m.f32[MODAL_ARR_ENV + ovSlot] ?? 0) : 0;
      m.setSlot(ovSlot, {
        active: true,
        phaseTurns: ovPrev > SILENCE_EPS ? (m.f32[MODAL_ARR_PHASE + ovSlot] ?? overInc) : overInc,
        phaseIncTurns: overInc,
        env: Math.min(0.65, ovPrev + overVel),
        decayMul: this.#overtoneDecayMul,
        panL: this.#panL[tube] ?? Math.SQRT1_2,
        panR: this.#panR[tube] ?? Math.SQRT1_2,
        attackSamples: 1,
        overtoneRatio: 0,
        overtoneAmp: 0,
      });
    }
  }

  #scheduleNextStrike(strikeDrive: number): void {
    const drive = Math.max(0, Math.min(1, strikeDrive));
    if (drive <= 0) {
      this.#nextStrikeSamples = -1;
      return;
    }
    const minS = 0.08 + 0.65 * (1 - drive);
    const maxS = 0.24 + 1.45 * (1 - drive);
    const waitS = minS + (maxS - minS) * this.#nextUnit();
    const samples = Math.round(waitS * this.sampleRate);
    this.#nextStrikeSamples = samples < 64 ? 64 : samples;
  }

  #anyActiveTube(): boolean {
    const i32 = this.#modal.i32;
    const f32 = this.#modal.f32;
    for (let s = 0; s < 10; s++) {
      if (i32[MODAL_ARR_ACTIVE + s] !== 0 && (f32[MODAL_ARR_ENV + s] ?? 0) > SILENCE_EPS) {
        return true;
      }
    }
    return false;
  }

  render(
    left: Float32Array,
    right: Float32Array | null,
    frameCount: number,
    params: Readonly<Partial<ChimeParams>>,
  ): void {
    if (!(left instanceof Float32Array) || left.length === 0) return;
    const rightBuf = right instanceof Float32Array ? right : null;
    const n = Math.min(frameCount | 0, left.length, rightBuf ? rightBuf.length : left.length);
    if (n <= 0) return;

    sanitizeChimeParams(params, this.#sanitized);
    const effMono = this.#sanitized.mono || rightBuf === null || rightBuf === left;
    this.#syncGeometry(this.#sanitized, effMono);
    const t = this.#targets;

    const m = this.#modal;
    const currentGain = m.f32[MODAL_F32_MASTER_ENV] ?? 0;

    if (t.gain <= 0) {
      m.f32[MODAL_F32_MASTER_ENV] = 0;
      m.f32[MODAL_F32_MASTER_TGT] = 0;
      for (let s = 0; s < 10; s++) {
        m.i32[MODAL_ARR_ACTIVE + s] = 0;
        m.f32[MODAL_ARR_ENV + s] = 0;
      }
      this.chimeLevel = 0;
      this.frames += n;
      left.fill(0, 0, n);
      if (rightBuf && rightBuf !== left) rightBuf.fill(0, 0, n);
      return;
    }

    if (t.strikeDrive > 0 && this.#nextStrikeSamples < 0) {
      this.#nextStrikeSamples = 0;
    }

    if (t.strikeDrive <= 0 && !this.#anyActiveTube() && currentGain <= SILENCE_EPS) {
      m.f32[MODAL_F32_MASTER_ENV] = 0;
      m.f32[MODAL_F32_MASTER_TGT] = 0;
      this.chimeLevel = 0;
      this.frames += n;
      left.fill(0, 0, n);
      if (rightBuf && rightBuf !== left) rightBuf.fill(0, 0, n);
      return;
    }

    const mono = t.mono || rightBuf === null || rightBuf === left;
    m.i32[MODAL_I32_MONO] = mono ? 1 : 0;
    m.f32[MODAL_F32_MASTER_TGT] = t.gain;

    let offset = 0;
    let peak = 0;
    while (offset < n) {
      if (this.#nextStrikeSamples === 0 && t.strikeDrive > 0) {
        this.#triggerStrike(t.strikeDrive, t.attackMix, t.overtoneMix);
        this.#scheduleNextStrike(t.strikeDrive);
      }
      const untilStrike =
        t.strikeDrive > 0 && this.#nextStrikeSamples > 0 ? this.#nextStrikeSamples : n - offset;
      const chunk = Math.min(CHIME_WASM_CHUNK_FRAMES, n - offset, untilStrike);
      m.renderBlock(chunk);
      const chunkPeak = m.f32[MODAL_F32_PEAK] ?? 0;
      if (chunkPeak > peak) peak = chunkPeak;

      if (chunk === 128) {
        left.set(m.outL128, offset);
        if (right && right !== left) {
          right.set(mono ? m.outL128 : m.outR128, offset);
        }
      } else {
        const wL = m.outL;
        const wR = m.outR;
        for (let i = 0; i < chunk; i++) {
          left[offset + i] = wL[i] ?? 0;
          if (rightBuf && rightBuf !== left) {
            rightBuf[offset + i] = mono ? (wL[i] ?? 0) : (wR[i] ?? 0);
          }
        }
      }

      if (t.strikeDrive > 0 && this.#nextStrikeSamples > 0) {
        this.#nextStrikeSamples -= chunk;
      }
      offset += chunk;
    }

    // Clear sub-threshold tails cleanly on calm wind so level returns to exact 0.
    let anyActive = false;
    let levelSum = 0;
    for (let s = 0; s < 10; s++) {
      if (m.i32[MODAL_ARR_ACTIVE + s] !== 0) {
        const e = m.f32[MODAL_ARR_ENV + s] ?? 0;
        if (e <= SILENCE_EPS) {
          m.i32[MODAL_ARR_ACTIVE + s] = 0;
          m.f32[MODAL_ARR_ENV + s] = 0;
        } else {
          anyActive = true;
          levelSum += e;
        }
      }
    }
    this.chimeLevel = flushDenormal(anyActive ? Math.min(1, peak + levelSum * 0.25) : 0);
    this.frames += n;
  }
}
