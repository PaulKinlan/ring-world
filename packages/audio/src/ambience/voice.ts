// Zero-allocation procedural ambience synthesizer: multi-band wind (low body + gusting air
// whistle), shelter & submersion low-pass attenuation, and stereo-panned water proximity bed
// transitioning from lapping shore to rushing flow (docs/tasks/audio-ambience.md).
//
// Plain TypeScript with zero Web Audio API globals so it runs identically in the AudioWorklet
// and Node tests. Nothing reachable from `render` allocates.
import {
  type AmbienceParams,
  computeAmbienceTargets,
  DEFAULT_AMBIENCE_PARAMS,
  emptyAmbienceTargets,
  ringSeedToAudioSeed,
} from './params.ts';
import { AMBIENCE_WASM_MAX_CHUNK, getAmbienceWasmRuntime } from './wasm/index.ts';

/** Time constant (seconds) smoothing continuous gain and cutoff changes across blocks. */
export const AMBIENCE_SMOOTH_S = 0.18;

const TWO_PI = Math.PI * 2;
const DENORMAL_FLOOR = 1e-20;

function flushDenormal(x: number): number {
  return Number.isFinite(x) && (x > DENORMAL_FLOOR || x < -DENORMAL_FLOOR) ? x : 0;
}

class NoiseGen {
  rng: number;
  constructor(seed: number) {
    this.rng = seed >>> 0 || 1;
  }
  next(): number {
    let x = this.rng;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rng = x >>> 0;
    return this.rng / 2147483648 - 1;
  }
  nextUnit(): number {
    this.next();
    return this.rng / 4294967296;
  }
}

/** One stereo TPT state-variable filter (Zavalishin), preallocated per voice band. */
class StereoSvf {
  ic1L = 0;
  ic2L = 0;
  ic1R = 0;
  ic2R = 0;
  a1 = 0;
  a2 = 0;
  a3 = 0;
  set(cutoffHz: number, q: number, sampleRate: number): void {
    const maxFc = sampleRate * 0.45;
    const minFc = Math.min(20, maxFc);
    const safeFc = Number.isFinite(cutoffHz) ? cutoffHz : minFc;
    const fc = safeFc < minFc ? minFc : Math.min(safeFc, maxFc);
    const safeQ = Number.isFinite(q) && q > 0.5 ? q : 0.5;
    const g = Math.tan((Math.PI * fc) / sampleRate);
    const kq = 1 / safeQ;
    const a1 = 1 / (1 + g * (g + kq));
    this.a1 = a1;
    this.a2 = g * a1;
    this.a3 = g * this.a2;
  }
  flush(): void {
    this.ic1L = flushDenormal(this.ic1L);
    this.ic2L = flushDenormal(this.ic2L);
    this.ic1R = flushDenormal(this.ic1R);
    this.ic2R = flushDenormal(this.ic2R);
  }
}

export class AmbienceVoice {
  readonly sampleRate: number;
  readonly seed: number;
  frames = 0;

  readonly #windNoiseL: NoiseGen;
  readonly #windNoiseR: NoiseGen;
  readonly #waterNoiseL: NoiseGen;
  readonly #waterNoiseR: NoiseGen;
  readonly #windBody = new StereoSvf();
  readonly #windWhistle = new StereoSvf();
  readonly #waterBed = new StereoSvf();
  readonly #masterLp = new StereoSvf();
  readonly #targets = emptyAmbienceTargets();
  readonly #sampleSmooth: number;

  // Per-ring subtle gust cycles and wind brightness factor derived deterministically from `seed`.
  readonly #gustHzA: number;
  readonly #gustHzB: number;
  readonly #gustPhase: number;
  readonly #windTint: number;

  // Smoothed continuous voice parameters.
  #windBodyGain: number;
  #windBodyHz: number;
  #windWhistleGain: number;
  #windWhistleHz: number;
  #windWhistleQ: number;
  #waterGainL: number;
  #waterGainR: number;
  #waterHz: number;
  #waterFlow: number;
  #masterHz: number;

  constructor(
    sampleRate: number,
    seed: bigint | number = 0x9e37_79b9,
    initialParams: Readonly<AmbienceParams> = DEFAULT_AMBIENCE_PARAMS,
    initialHeightM = 0,
    initialSpeedMps = 0,
    initialWindOverride = -1,
  ) {
    this.sampleRate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48_000;
    const s = ringSeedToAudioSeed(seed);
    this.seed = s;
    const cfg = new NoiseGen(s ^ 0xa5a5_5a5a);
    this.#gustHzA = 0.095 + 0.06 * cfg.nextUnit();
    this.#gustHzB = 0.047 + 0.04 * cfg.nextUnit();
    this.#gustPhase = cfg.nextUnit() * TWO_PI;
    this.#windTint = 0.9 + 0.2 * cfg.nextUnit();

    this.#windNoiseL = new NoiseGen(s);
    this.#windNoiseR = new NoiseGen(s ^ 0x5bd1_e995);
    this.#waterNoiseL = new NoiseGen(s ^ 0x27d4_eb2d);
    this.#waterNoiseR = new NoiseGen(s ^ 0x1656_67b1);
    this.#sampleSmooth = 1 - Math.exp(-1 / (AMBIENCE_SMOOTH_S * this.sampleRate));

    computeAmbienceTargets(
      initialHeightM,
      initialSpeedMps,
      initialParams,
      this.#targets,
      initialWindOverride,
    );
    const t = this.#targets;
    this.#windBodyGain = t.windBodyGain;
    this.#windBodyHz = t.windBodyCutoffHz;
    this.#windWhistleGain = t.windWhistleGain;
    this.#windWhistleHz = t.windWhistleCutoffHz;
    this.#windWhistleQ = t.windWhistleQ;
    this.#waterGainL = t.waterGainL;
    this.#waterGainR = t.waterGainR;
    this.#waterHz = t.waterCutoffHz;
    this.#waterFlow = t.waterFlow;
    this.#masterHz = t.masterCutoffHz;
  }

  /** Current smoothed wind body gain (reported in diagnostic stats). */
  get windLevel(): number {
    return this.#windBodyGain;
  }

  /** Current smoothed RMS water stereo pan gain (reported in diagnostic stats). */
  get waterLevel(): number {
    return Math.hypot(this.#waterGainL, this.#waterGainR);
  }

  /**
   * Renders `n` frames into `left` (and optionally `right`). Strictly allocation-free and
   * outputs finite samples soft-limited into `[-1, 1]`.
   */
  render(
    left: Float32Array,
    right: Float32Array | null,
    n: number,
    heightM: number,
    speedMps: number,
    params: Readonly<AmbienceParams>,
    windStrengthOverride = -1,
  ): void {
    if (!left || !Number.isFinite(n) || n <= 0) return;
    const count = Math.min(Math.floor(n), left.length, right ? right.length : left.length);
    if (count <= 0) return;

    const t = this.#targets;
    computeAmbienceTargets(heightM, speedMps, params, t, windStrengthOverride);

    let wbG = this.#windBodyGain;
    let wwG = this.#windWhistleGain;
    let waGL = this.#waterGainL;
    let waGR = this.#waterGainR;
    const tWbG = t.windBodyGain;
    const tWwG = t.windWhistleGain;
    const tWaGL = t.waterGainL;
    const tWaGR = t.waterGainR;

    const wb = this.#windBody;
    const ww = this.#windWhistle;
    const wat = this.#waterBed;
    const mst = this.#masterLp;

    const active =
      wbG > 1e-6 ||
      tWbG > 1e-6 ||
      wwG > 1e-6 ||
      tWwG > 1e-6 ||
      waGL > 1e-6 ||
      tWaGL > 1e-6 ||
      waGR > 1e-6 ||
      tWaGR > 1e-6;

    if (!active) {
      for (let i = 0; i < count; i++) {
        left[i] = 0;
        if (right) right[i] = 0;
      }
      wb.ic1L = 0;
      wb.ic2L = 0;
      wb.ic1R = 0;
      wb.ic2R = 0;
      ww.ic1L = 0;
      ww.ic2L = 0;
      ww.ic1R = 0;
      ww.ic2R = 0;
      wat.ic1L = 0;
      wat.ic2L = 0;
      wat.ic1R = 0;
      wat.ic2R = 0;
      mst.ic1L = 0;
      mst.ic2L = 0;
      mst.ic1R = 0;
      mst.ic2R = 0;
      this.#windBodyGain = 0;
      this.#windWhistleGain = 0;
      this.#waterGainL = 0;
      this.#waterGainR = 0;
      this.frames += count;
      return;
    }

    const k = this.#sampleSmooth;
    const blockAlpha = 1 - (1 - k) ** count;

    // Slew filter frequencies once per quantum at the block rate to avoid per-sample tan().
    this.#windBodyHz += (t.windBodyCutoffHz - this.#windBodyHz) * blockAlpha;
    this.#windWhistleHz += (t.windWhistleCutoffHz - this.#windWhistleHz) * blockAlpha;
    this.#windWhistleQ += (t.windWhistleQ - this.#windWhistleQ) * blockAlpha;
    this.#waterHz += (t.waterCutoffHz - this.#waterHz) * blockAlpha;
    this.#waterFlow += (t.waterFlow - this.#waterFlow) * blockAlpha;
    this.#masterHz += (t.masterCutoffHz - this.#masterHz) * blockAlpha;

    const timeS = this.frames / this.sampleRate;
    const gustWave =
      0.62 * Math.sin(TWO_PI * this.#gustHzA * timeS) +
      0.38 * Math.sin(TWO_PI * this.#gustHzB * timeS + this.#gustPhase);
    const gustAmp = 1 + 0.34 * gustWave;
    const gustFreq = this.#windTint * (1 + 0.16 * gustWave);

    // Slow irregular shore-lap envelope at low waterFlow, flattening to steady rush at waterFlow = 1.
    const lapRaw =
      0.5 +
      0.32 * Math.sin(TWO_PI * 0.21 * timeS + 0.4) +
      0.18 * Math.sin(TWO_PI * 0.137 * timeS + 2.1);
    const lapPulse = 0.14 + 0.86 * lapRaw * lapRaw;
    const flow = this.#waterFlow;
    const waterEnv = lapPulse + (1 - lapPulse) * flow;
    const waterFreqMod = 0.72 + 0.28 * waterEnv;

    const sr = this.sampleRate;
    wb.set(this.#windBodyHz * gustFreq, 0.85, sr);
    ww.set(this.#windWhistleHz * gustFreq, this.#windWhistleQ, sr);
    wat.set(this.#waterHz * waterFreqMod, 0.72, sr);
    mst.set(this.#masterHz, Math.SQRT1_2, sr);

    const mono = t.mono;
    const hasRight = right !== null;

    if (this.#renderWasm(left, right, count, k, gustAmp, waterEnv, hasRight, mono)) {
      this.frames += count;
      return;
    }

    const wnL = this.#windNoiseL;
    const wnR = this.#windNoiseR;
    const qnL = this.#waterNoiseL;
    const qnR = this.#waterNoiseR;

    const wbA1 = wb.a1;
    const wbA2 = wb.a2;
    const wbA3 = wb.a3;
    let wb1L = wb.ic1L;
    let wb2L = wb.ic2L;
    let wb1R = wb.ic1R;
    let wb2R = wb.ic2R;

    const wwA1 = ww.a1;
    const wwA2 = ww.a2;
    const wwA3 = ww.a3;
    let ww1L = ww.ic1L;
    let ww2L = ww.ic2L;
    let ww1R = ww.ic1R;
    let ww2R = ww.ic2R;

    const waA1 = wat.a1;
    const waA2 = wat.a2;
    const waA3 = wat.a3;
    let wa1L = wat.ic1L;
    let wa2L = wat.ic2L;
    let wa1R = wat.ic1R;
    let wa2R = wat.ic2R;

    const mA1 = mst.a1;
    const mA2 = mst.a2;
    const mA3 = mst.a3;
    let m1L = mst.ic1L;
    let m2L = mst.ic2L;
    let m1R = mst.ic1R;
    let m2R = mst.ic2R;

    for (let i = 0; i < count; i++) {
      wbG += (tWbG - wbG) * k;
      wwG += (tWwG - wwG) * k;
      waGL += (tWaGL - waGL) * k;
      waGR += (tWaGR - waGR) * k;

      const wg = wbG * gustAmp;
      const whg = wwG * gustAmp;
      const wl = hasRight
        ? waGL * waterEnv
        : Math.sqrt(waGL * waGL + waGR * waGR) * Math.SQRT1_2 * waterEnv;
      const wr = waGR * waterEnv;

      // Left channel noise & SVF stack.
      const nWindL = wnL.next();
      let v3 = nWindL - wb2L;
      let v1 = wbA1 * wb1L + wbA2 * v3;
      let v2 = wb2L + wbA2 * wb1L + wbA3 * v3;
      wb1L = 2 * v1 - wb1L;
      wb2L = 2 * v2 - wb2L;
      const bodyL = v2;

      v3 = nWindL - ww2L;
      v1 = wwA1 * ww1L + wwA2 * v3;
      v2 = ww2L + wwA2 * ww1L + wwA3 * v3;
      ww1L = 2 * v1 - ww1L;
      ww2L = 2 * v2 - ww2L;
      const whistleL = v1; // band-pass output

      const nWatL = qnL.next();
      v3 = nWatL - wa2L;
      v1 = waA1 * wa1L + waA2 * v3;
      v2 = wa2L + waA2 * wa1L + waA3 * v3;
      wa1L = 2 * v1 - wa1L;
      wa2L = 2 * v2 - wa2L;
      const waterL = v2;

      const mixL = bodyL * wg + whistleL * whg + waterL * wl;
      v3 = mixL - m2L;
      v1 = mA1 * m1L + mA2 * v3;
      const filtL = m2L + mA2 * m1L + mA3 * v3;
      m1L = 2 * v1 - m1L;
      m2L = 2 * filtL - m2L;

      if (hasRight) {
        const nWindR = wnR.next();
        v3 = nWindR - wb2R;
        v1 = wbA1 * wb1R + wbA2 * v3;
        v2 = wb2R + wbA2 * wb1R + wbA3 * v3;
        wb1R = 2 * v1 - wb1R;
        wb2R = 2 * v2 - wb2R;
        const bodyR = v2;

        v3 = nWindR - ww2R;
        v1 = wwA1 * ww1R + wwA2 * v3;
        v2 = ww2R + wwA2 * ww1R + wwA3 * v3;
        ww1R = 2 * v1 - ww1R;
        ww2R = 2 * v2 - ww2R;
        const whistleR = v1;

        const nWatR = qnR.next();
        v3 = nWatR - wa2R;
        v1 = waA1 * wa1R + waA2 * v3;
        v2 = wa2R + waA2 * wa1R + waA3 * v3;
        wa1R = 2 * v1 - wa1R;
        wa2R = 2 * v2 - wa2R;
        const waterR = v2;

        const mixR = bodyR * wg + whistleR * whg + waterR * wr;
        v3 = mixR - m2R;
        v1 = mA1 * m1R + mA2 * v3;
        const filtR = m2R + mA2 * m1R + mA3 * v3;
        m1R = 2 * v1 - m1R;
        m2R = 2 * filtR - m2R;

        if (mono) {
          // Constant-power mono collapse for uncorrelated stereo noise channels.
          const sum = flushDenormal(Math.tanh((filtL + filtR) * Math.SQRT1_2));
          left[i] = sum;
          right[i] = sum;
        } else {
          left[i] = flushDenormal(Math.tanh(filtL));
          right[i] = flushDenormal(Math.tanh(filtR));
        }
      } else {
        left[i] = flushDenormal(Math.tanh(filtL));
      }
    }

    wb.ic1L = wb1L;
    wb.ic2L = wb2L;
    wb.ic1R = wb1R;
    wb.ic2R = wb2R;
    ww.ic1L = ww1L;
    ww.ic2L = ww2L;
    ww.ic1R = ww1R;
    ww.ic2R = ww2R;
    wat.ic1L = wa1L;
    wat.ic2L = wa2L;
    wat.ic1R = wa1R;
    wat.ic2R = wa2R;
    mst.ic1L = m1L;
    mst.ic2L = m2L;
    mst.ic1R = m1R;
    mst.ic2R = m2R;
    wb.flush();
    ww.flush();
    wat.flush();
    mst.flush();

    this.#windBodyGain = wbG;
    this.#windWhistleGain = wwG;
    this.#waterGainL = waGL;
    this.#waterGainR = waGR;
    this.frames += count;
  }

  #renderWasm(
    left: Float32Array,
    right: Float32Array | null,
    count: number,
    k: number,
    gustAmp: number,
    waterEnv: number,
    hasRight: boolean,
    mono: boolean,
  ): boolean {
    const rt = getAmbienceWasmRuntime();
    if (!rt) return false;

    const t = this.#targets;
    const wb = this.#windBody;
    const ww = this.#windWhistle;
    const wat = this.#waterBed;
    const mst = this.#masterLp;
    const wnL = this.#windNoiseL;
    const wnR = this.#windNoiseR;
    const qnL = this.#waterNoiseL;
    const qnR = this.#waterNoiseR;

    const rng = rt.rng;
    const f64 = rt.f64;

    rng[0] = wnL.rng;
    rng[1] = wnR.rng;
    rng[2] = qnL.rng;
    rng[3] = qnR.rng;

    f64[0] = this.#windBodyGain;
    f64[1] = this.#windWhistleGain;
    f64[2] = this.#waterGainL;
    f64[3] = this.#waterGainR;
    f64[4] = t.windBodyGain;
    f64[5] = t.windWhistleGain;
    f64[6] = t.waterGainL;
    f64[7] = t.waterGainR;
    f64[8] = k;
    f64[9] = gustAmp;
    f64[10] = waterEnv;

    f64[12] = wb.a1;
    f64[13] = wb.a2;
    f64[14] = wb.a3;
    f64[15] = ww.a1;
    f64[16] = ww.a2;
    f64[17] = ww.a3;
    f64[18] = wat.a1;
    f64[19] = wat.a2;
    f64[20] = wat.a3;
    f64[21] = mst.a1;
    f64[22] = mst.a2;
    f64[23] = mst.a3;

    f64[24] = wb.ic1L;
    f64[25] = wb.ic2L;
    f64[26] = wb.ic1R;
    f64[27] = wb.ic2R;
    f64[28] = ww.ic1L;
    f64[29] = ww.ic2L;
    f64[30] = ww.ic1R;
    f64[31] = ww.ic2R;
    f64[32] = wat.ic1L;
    f64[33] = wat.ic2L;
    f64[34] = wat.ic1R;
    f64[35] = wat.ic2R;
    f64[36] = mst.ic1L;
    f64[37] = mst.ic2L;
    f64[38] = mst.ic1R;
    f64[39] = mst.ic2R;

    const hr = hasRight ? 1 : 0;
    const mn = mono ? 1 : 0;

    if (count === 128 && rt.exports.renderBlock(128, hr, mn) === 128) {
      left.set(rt.outL128);
      if (right) right.set(rt.outR128);
    } else {
      const outL = rt.outL;
      const outR = rt.outR;
      let done = 0;
      while (done < count) {
        const chunk = Math.min(AMBIENCE_WASM_MAX_CHUNK, count - done);
        if (rt.exports.renderBlock(chunk, hr, mn) !== chunk) return false;
        for (let i = 0; i < chunk; i++) {
          left[done + i] = outL[i] as number;
          if (right) right[done + i] = outR[i] as number;
        }
        done += chunk;
      }
    }

    wnL.rng = rng[0] ?? wnL.rng;
    wnR.rng = rng[1] ?? wnR.rng;
    qnL.rng = rng[2] ?? qnL.rng;
    qnR.rng = rng[3] ?? qnR.rng;

    this.#windBodyGain = f64[0] ?? 0;
    this.#windWhistleGain = f64[1] ?? 0;
    this.#waterGainL = f64[2] ?? 0;
    this.#waterGainR = f64[3] ?? 0;

    wb.ic1L = f64[24] ?? 0;
    wb.ic2L = f64[25] ?? 0;
    wb.ic1R = f64[26] ?? 0;
    wb.ic2R = f64[27] ?? 0;
    ww.ic1L = f64[28] ?? 0;
    ww.ic2L = f64[29] ?? 0;
    ww.ic1R = f64[30] ?? 0;
    ww.ic2R = f64[31] ?? 0;
    wat.ic1L = f64[32] ?? 0;
    wat.ic2L = f64[33] ?? 0;
    wat.ic1R = f64[34] ?? 0;
    wat.ic2R = f64[35] ?? 0;
    mst.ic1L = f64[36] ?? 0;
    mst.ic2L = f64[37] ?? 0;
    mst.ic1R = f64[38] ?? 0;
    mst.ic2R = f64[39] ?? 0;
    return true;
  }
}
