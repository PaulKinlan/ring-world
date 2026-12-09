// Zero-allocation procedural modal wind-chime synthesizer (`docs/tasks/physical-artifacts.md`).
// Composes 5 fundamental + 5 overtone 2-pole resonators excited by deterministic wind-gust strikes,
// exact silence when muted or calm (`< 0.03`), stereo equal-power panning, soft peak ceiling `<= 0.5`,
// and synchronous <= 4,096 B WAT/WASM block synthesis with transparent TS fallback.
import {
  clamp01,
  clampFinite,
  flushDenormal,
  safeSampleRate,
  TWO_PI,
  writeConstantPowerPan,
  XorShift32,
} from '../soundscape/dsp.ts';
import {
  CHIME_TUBE_COUNT,
  type ChimeParams,
  type ChimeTargets,
  computeChimeTargets,
  DEFAULT_CHIME_PARAMS,
  emptyChimeParams,
  emptyChimeTargets,
  fillScaleFrequenciesHz,
  sanitizeChimeParams,
} from './params.ts';
import {
  CHIME_WASM_CHUNK_FRAMES,
  CHIME_WASM_LEFT_F32_OFFSET,
  CHIME_WASM_NEXT_STRIKE_I32_OFFSET,
  CHIME_WASM_RIGHT_F32_OFFSET,
  CHIME_WASM_STATE_F64_OFFSET,
  type ChimeWasmInstance,
  createChimeWasmInstance,
} from './wasm/index.ts';

const GAIN_SMOOTH_S = 0.02;
const PEAK_CEILING = 0.5;
const LN_1000 = 6.907755278982137;

function softLimit(raw: number): number {
  if (raw === 0) return 0;
  if (!Number.isFinite(raw)) {
    return raw > 0 ? PEAK_CEILING : raw < 0 ? -PEAK_CEILING : 0;
  }
  const abs = raw < 0 ? -raw : raw;
  const limited = (PEAK_CEILING * raw) / (PEAK_CEILING + abs);
  const flushed = flushDenormal(limited);
  return flushed === 0 ? 0 : flushed;
}

export class ChimeVoice {
  readonly sampleRate: number;
  frames = 0;

  readonly #sanitized: ChimeParams = emptyChimeParams();
  readonly #targets: ChimeTargets = emptyChimeTargets();
  readonly #rng: XorShift32;

  readonly #wasm: ChimeWasmInstance | null;
  readonly #q128L: Float32Array | null;
  readonly #q128R: Float32Array | null;

  readonly #freqs = new Float64Array(CHIME_TUBE_COUNT);
  readonly #a1: Float64Array;
  readonly #a2: Float64Array;
  readonly #sinW: Float64Array;
  readonly #y1: Float64Array;
  readonly #y2: Float64Array;

  readonly #oa1: Float64Array;
  readonly #oa2: Float64Array;
  readonly #oSinW: Float64Array;
  readonly #oy1: Float64Array;
  readonly #oy2: Float64Array;

  readonly #tubePanL: Float32Array;
  readonly #tubePanR: Float32Array;
  readonly #panScratch = new Float32Array(2);

  readonly #gainAlpha: number;
  #currentGain: number;
  #activeScaleId = -1;
  #activeMaterialId = -1;
  #activeSeed = -1;
  #lastPan = Number.NaN;
  #lastMono = false;
  #nextStrikeSamples = 0;
  #chimeLevel = 0;

  constructor(sampleRate: number, initialParams: Readonly<ChimeParams> = DEFAULT_CHIME_PARAMS) {
    const sr = safeSampleRate(sampleRate);
    this.sampleRate = sr;
    sanitizeChimeParams(initialParams, this.#sanitized);
    computeChimeTargets(this.#sanitized, this.#targets);
    this.#rng = new XorShift32(this.#targets.seed ^ 0x517c_c1b7);
    this.#gainAlpha = 1 - Math.exp(-1 / (GAIN_SMOOTH_S * sr));
    this.#currentGain = this.#targets.gain;

    const wasm = createChimeWasmInstance();
    this.#wasm = wasm;
    if (wasm) {
      wasm.init(sr, this.#rng.rng, this.#gainAlpha, this.#currentGain);
      this.#a1 = wasm.a1;
      this.#a2 = wasm.a2;
      this.#sinW = wasm.sinW;
      this.#y1 = wasm.y1;
      this.#y2 = wasm.y2;
      this.#oa1 = wasm.oa1;
      this.#oa2 = wasm.oa2;
      this.#oSinW = wasm.oSinW;
      this.#oy1 = wasm.oy1;
      this.#oy2 = wasm.oy2;
      this.#tubePanL = wasm.panL;
      this.#tubePanR = wasm.panR;
      this.#q128L = new Float32Array(wasm.mem.buffer, CHIME_WASM_LEFT_F32_OFFSET * 4, 128);
      this.#q128R = new Float32Array(wasm.mem.buffer, CHIME_WASM_RIGHT_F32_OFFSET * 4, 128);
    } else {
      this.#a1 = new Float64Array(CHIME_TUBE_COUNT);
      this.#a2 = new Float64Array(CHIME_TUBE_COUNT);
      this.#sinW = new Float64Array(CHIME_TUBE_COUNT);
      this.#y1 = new Float64Array(CHIME_TUBE_COUNT);
      this.#y2 = new Float64Array(CHIME_TUBE_COUNT);
      this.#oa1 = new Float64Array(CHIME_TUBE_COUNT);
      this.#oa2 = new Float64Array(CHIME_TUBE_COUNT);
      this.#oSinW = new Float64Array(CHIME_TUBE_COUNT);
      this.#oy1 = new Float64Array(CHIME_TUBE_COUNT);
      this.#oy2 = new Float64Array(CHIME_TUBE_COUNT);
      this.#tubePanL = new Float32Array(CHIME_TUBE_COUNT);
      this.#tubePanR = new Float32Array(CHIME_TUBE_COUNT);
      this.#q128L = null;
      this.#q128R = null;
    }

    this.#configureModes(this.#targets);
    this.#configurePanning(this.#targets.pan, this.#targets.mono);
  }

  get chimeLevel(): number {
    return this.#chimeLevel;
  }

  /** Returns a freshly cloned snapshot of the latest sanitized params (tests/diagnostics only). */
  paramsSnapshot(): ChimeParams {
    return { ...this.#sanitized };
  }

  #configureModes(t: ChimeTargets): void {
    if (
      this.#activeScaleId === t.scaleId &&
      this.#activeMaterialId === t.materialId &&
      this.#activeSeed === t.seed
    ) {
      return;
    }
    this.#activeScaleId = t.scaleId;
    this.#activeMaterialId = t.materialId;
    this.#activeSeed = t.seed;

    fillScaleFrequenciesHz(t.scaleId, t.seed, this.#freqs);
    const sr = this.sampleRate;
    const nyquistSafe = sr * 0.45;
    const decayFund = Math.exp(-LN_1000 / (Math.max(0.15, t.decayS) * sr));
    const decayOver = Math.exp(-LN_1000 / (Math.max(0.08, t.decayS * 0.48) * sr));

    for (let i = 0; i < CHIME_TUBE_COUNT; i++) {
      const f = Math.min(nyquistSafe, this.#freqs[i] ?? 440);
      const w = (TWO_PI * f) / sr;
      this.#a1[i] = 2 * decayFund * Math.cos(w);
      this.#a2[i] = -(decayFund * decayFund);
      this.#sinW[i] = Math.sin(w);

      const fo = Math.min(nyquistSafe, f * t.overtoneRatio);
      const wo = (TWO_PI * fo) / sr;
      this.#oa1[i] = 2 * decayOver * Math.cos(wo);
      this.#oa2[i] = -(decayOver * decayOver);
      this.#oSinW[i] = Math.sin(wo);

      // Clear resonator history on mode/pole switch to avoid transient IIR spikes.
      this.#y1[i] = 0;
      this.#y2[i] = 0;
      this.#oy1[i] = 0;
      this.#oy2[i] = 0;
    }
  }

  #configurePanning(pan: number, mono: boolean): void {
    if (this.#lastPan === pan && this.#lastMono === mono) return;
    this.#lastPan = pan;
    this.#lastMono = mono;
    const spreadScale = mono ? 0 : 0.08 * (1 - Math.abs(pan));
    for (let i = 0; i < CHIME_TUBE_COUNT; i++) {
      const p = mono ? 0 : clampFinite(pan + (i - 2) * spreadScale, -1, 1, 0);
      writeConstantPowerPan(p, mono, this.#panScratch, 0);
      this.#tubePanL[i] = this.#panScratch[0] ?? Math.SQRT1_2;
      this.#tubePanR[i] = this.#panScratch[1] ?? Math.SQRT1_2;
    }
  }

  #triggerStrike(t: ChimeTargets): void {
    const tube = Math.floor(this.#rng.nextUnit() * CHIME_TUBE_COUNT) % CHIME_TUBE_COUNT;
    const velocity = (0.12 + 0.16 * this.#rng.nextUnit()) * t.strikeDrive * t.attackMix;
    this.#y1[tube] = (this.#y1[tube] ?? 0) + velocity * (this.#sinW[tube] ?? 0);
    const overVel = velocity * t.overtoneMix;
    this.#oy1[tube] = (this.#oy1[tube] ?? 0) + overVel * (this.#oSinW[tube] ?? 0);
  }

  #scheduleNextStrike(t: ChimeTargets): void {
    const drive = clamp01(t.strikeDrive);
    if (drive <= 0) {
      this.#nextStrikeSamples = -1;
      return;
    }
    const minS = 0.08 + 0.65 * (1 - drive);
    const maxS = 0.24 + 1.45 * (1 - drive);
    const waitS = minS + (maxS - minS) * this.#rng.nextUnit();
    this.#nextStrikeSamples = Math.max(64, Math.round(waitS * this.sampleRate));
  }

  /**
   * Renders `n` stereo or mono samples into `left` (and `right` when provided).
   * Zero heap allocations; finite outputs capped at `<= 0.5`; exact `0` when silent.
   */
  render(
    left: Float32Array,
    right: Float32Array | null,
    n: number,
    params: Readonly<Partial<ChimeParams>>,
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

    sanitizeChimeParams(params, this.#sanitized);
    const t = computeChimeTargets(this.#sanitized, this.#targets);
    const hasRight = right !== null;
    const mono = t.mono || !hasRight;
    this.#configureModes(t);
    this.#configurePanning(t.pan, mono);

    if (t.strikeDrive > 0 && this.#nextStrikeSamples < 0) {
      this.#nextStrikeSamples = 0;
    } else if (t.strikeDrive <= 0) {
      this.#nextStrikeSamples = -1;
    }

    // Fast exact-silence path when muted or completely unexcited.
    let energy = 0;
    const y1Arr = this.#y1;
    const y2Arr = this.#y2;
    const oy1Arr = this.#oy1;
    const oy2Arr = this.#oy2;
    for (let k = 0; k < CHIME_TUBE_COUNT; k++) {
      energy +=
        Math.abs(y1Arr[k] ?? 0) +
        Math.abs(y2Arr[k] ?? 0) +
        Math.abs(oy1Arr[k] ?? 0) +
        Math.abs(oy2Arr[k] ?? 0);
    }
    if (t.strikeDrive <= 0 && (t.gain <= 0 || energy <= 1e-12)) {
      if (t.gain <= 0) {
        this.#currentGain = 0;
        for (let k = 0; k < CHIME_TUBE_COUNT; k++) {
          y1Arr[k] = 0;
          y2Arr[k] = 0;
          oy1Arr[k] = 0;
          oy2Arr[k] = 0;
        }
      }
      this.#wasm?.syncMeta(this.#currentGain, this.#nextStrikeSamples);
      for (let i = 0; i < count; i++) {
        left[i] = 0;
        if (right) right[i] = 0;
      }
      this.#chimeLevel = 0;
      this.frames += count;
      return;
    }

    const wasm = this.#wasm;
    if (wasm) {
      wasm.syncMeta(this.#currentGain, this.#nextStrikeSamples);
      const memF32 = wasm.memF32;
      const hasRightFlag = hasRight ? 1 : 0;
      const monoFlag = mono ? 1 : 0;
      let maxWasmOut = 0;
      if (
        count === 128 &&
        left.length === 128 &&
        (right === null || right.length === 128) &&
        this.#q128L !== null &&
        this.#q128R !== null
      ) {
        maxWasmOut = wasm.renderBlock(
          128,
          hasRightFlag,
          monoFlag,
          t.gain,
          t.strikeDrive,
          t.attackMix,
          t.overtoneMix,
          1,
        );
        left.set(this.#q128L);
        if (right !== null) right.set(this.#q128R);
      } else {
        let off = 0;
        while (off < count) {
          const chunk = Math.min(CHIME_WASM_CHUNK_FRAMES, count - off);
          const isLast = off + chunk >= count ? 1 : 0;
          const chunkMax = wasm.renderBlock(
            chunk,
            hasRightFlag,
            monoFlag,
            t.gain,
            t.strikeDrive,
            t.attackMix,
            t.overtoneMix,
            isLast,
          );
          if (chunkMax > maxWasmOut) maxWasmOut = chunkMax;
          if (right !== null) {
            for (let k = 0; k < chunk; k++) {
              left[off + k] = memF32[CHIME_WASM_LEFT_F32_OFFSET + k] ?? 0;
              right[off + k] = memF32[CHIME_WASM_RIGHT_F32_OFFSET + k] ?? 0;
            }
          } else {
            for (let k = 0; k < chunk; k++) {
              left[off + k] = memF32[CHIME_WASM_LEFT_F32_OFFSET + k] ?? 0;
            }
          }
          off += chunk;
        }
      }
      const rawGain = wasm.memF64[CHIME_WASM_STATE_F64_OFFSET] ?? 0;
      this.#currentGain = rawGain <= 1e-7 && t.gain === 0 ? 0 : flushDenormal(rawGain);
      this.#nextStrikeSamples = wasm.memI32[CHIME_WASM_NEXT_STRIKE_I32_OFFSET] ?? -1;
      this.#chimeLevel = maxWasmOut;
      this.frames += count;
      return;
    }

    const alpha = this.#gainAlpha;
    const targetGain = t.gain;
    const a1Arr = this.#a1;
    const a2Arr = this.#a2;
    const oa1Arr = this.#oa1;
    const oa2Arr = this.#oa2;
    const panLArr = this.#tubePanL;
    const panRArr = this.#tubePanR;
    let g = this.#currentGain;
    let maxOut = 0;

    for (let i = 0; i < count; i++) {
      g += (targetGain - g) * alpha;
      if (this.#nextStrikeSamples >= 0) {
        if (this.#nextStrikeSamples === 0) {
          this.#triggerStrike(t);
          this.#scheduleNextStrike(t);
        } else {
          this.#nextStrikeSamples--;
        }
      }

      let sumL = 0;
      let sumR = 0;
      for (let k = 0; k < CHIME_TUBE_COUNT; k++) {
        const y1k = y1Arr[k] ?? 0;
        const y2k = y2Arr[k] ?? 0;
        const yn = (a1Arr[k] ?? 0) * y1k + (a2Arr[k] ?? 0) * y2k;
        y2Arr[k] = y1k;
        y1Arr[k] = yn;

        const oy1k = oy1Arr[k] ?? 0;
        const oy2k = oy2Arr[k] ?? 0;
        const oyn = (oa1Arr[k] ?? 0) * oy1k + (oa2Arr[k] ?? 0) * oy2k;
        oy2Arr[k] = oy1k;
        oy1Arr[k] = oyn;

        const tube = yn + oyn;
        sumL += tube * (panLArr[k] ?? 0);
        sumR += tube * (panRArr[k] ?? 0);
      }

      const cleanL = softLimit(sumL * g);
      left[i] = cleanL;
      const absL = cleanL < 0 ? -cleanL : cleanL;
      if (absL > maxOut) maxOut = absL;

      if (hasRight) {
        if (mono) {
          right[i] = cleanL;
        } else {
          const cleanR = softLimit(sumR * g);
          right[i] = cleanR;
          const absR = cleanR < 0 ? -cleanR : cleanR;
          if (absR > maxOut) maxOut = absR;
        }
      }
    }

    for (let k = 0; k < CHIME_TUBE_COUNT; k++) {
      y1Arr[k] = flushDenormal(y1Arr[k] ?? 0);
      y2Arr[k] = flushDenormal(y2Arr[k] ?? 0);
      oy1Arr[k] = flushDenormal(oy1Arr[k] ?? 0);
      oy2Arr[k] = flushDenormal(oy2Arr[k] ?? 0);
    }

    this.#currentGain = g <= 1e-7 && targetGain === 0 ? 0 : flushDenormal(g);
    this.#chimeLevel = maxOut;
    this.frames += count;
  }
}
