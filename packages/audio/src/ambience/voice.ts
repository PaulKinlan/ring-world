// Zero-allocation procedural ambience synthesizer backed by shared `dsp-wasm/noise-svf-simd`.
import { clamp, nextXorshift32, onePoleAlpha } from '../dsp-wasm/dsp-shared.ts';
import {
  type NoiseSvfSimdInstance,
  NSVF_F32_ENV4,
  NSVF_F32_MASTER_LP_ALPHA,
  NSVF_F32_MASTER_LP_L,
  NSVF_F32_MASTER_LP_R,
  NSVF_I32_CASCADE2,
  NSVF_I32_MONO,
} from '../dsp-wasm/noise-svf-simd/index.ts';
import {
  type AmbienceParams,
  computeAmbienceTargets,
  DEFAULT_AMBIENCE_PARAMS,
  emptyAmbienceTargets,
  ringSeedToAudioSeed,
} from './params.ts';
import { AMBIENCE_WASM_MAX_CHUNK, createAmbienceSimdRuntime } from './wasm/index.ts';

/** Time constant (seconds) smoothing continuous gain and cutoff changes across blocks. */
export const AMBIENCE_SMOOTH_S = 0.18;
const TWO_PI = Math.PI * 2;

export class AmbienceVoice {
  readonly sampleRate: number;
  readonly seed: number;
  frames = 0;

  readonly #k: NoiseSvfSimdInstance;
  readonly #targets = emptyAmbienceTargets();
  readonly #sampleSmooth: number;
  readonly #gustHzA: number;
  readonly #gustHzB: number;
  readonly #gustPhase: number;
  readonly #windTint: number;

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

    let cfg = (s ^ 0xa5a5_5a5a) >>> 0 || 1;
    const nextUnit = (): number => {
      cfg = nextXorshift32(cfg);
      return cfg / 4_294_967_296;
    };
    this.#gustHzA = 0.095 + 0.06 * nextUnit();
    this.#gustHzB = 0.047 + 0.04 * nextUnit();
    this.#gustPhase = nextUnit() * TWO_PI;
    this.#windTint = 0.9 + 0.2 * nextUnit();

    this.#k = createAmbienceSimdRuntime(s);
    this.#k.i32[NSVF_I32_CASCADE2] = 0;
    this.#sampleSmooth = onePoleAlpha(this.sampleRate, AMBIENCE_SMOOTH_S);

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

    this.#k.f32[NSVF_F32_ENV4] = this.#windBodyGain;
    this.#k.f32[NSVF_F32_ENV4 + 1] = this.#windBodyGain;
    this.#k.f32[NSVF_F32_ENV4 + 2] = this.#waterGainL;
    this.#k.f32[NSVF_F32_ENV4 + 3] = this.#waterGainR;
  }

  get windLevel(): number {
    return this.#windBodyGain;
  }

  get waterLevel(): number {
    return Math.hypot(this.#waterGainL, this.#waterGainR);
  }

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

    const active =
      this.#windBodyGain > 1e-6 ||
      t.windBodyGain > 1e-6 ||
      this.#windWhistleGain > 1e-6 ||
      t.windWhistleGain > 1e-6 ||
      this.#waterGainL > 1e-6 ||
      t.waterGainL > 1e-6 ||
      this.#waterGainR > 1e-6 ||
      t.waterGainR > 1e-6;

    const k = this.#k;
    if (!active) {
      left.fill(0, 0, count);
      if (right) right.fill(0, 0, count);
      k.f32[NSVF_F32_ENV4] = 0;
      k.f32[NSVF_F32_ENV4 + 1] = 0;
      k.f32[NSVF_F32_ENV4 + 2] = 0;
      k.f32[NSVF_F32_ENV4 + 3] = 0;
      k.f32[NSVF_F32_MASTER_LP_L] = 0;
      k.f32[NSVF_F32_MASTER_LP_R] = 0;
      this.#windBodyGain = 0;
      this.#windWhistleGain = 0;
      this.#waterGainL = 0;
      this.#waterGainR = 0;
      this.frames += count;
      return;
    }

    const alpha = this.#sampleSmooth;
    const blockAlpha = 1 - (1 - alpha) ** count;

    this.#windBodyGain += (t.windBodyGain - this.#windBodyGain) * blockAlpha;
    this.#windWhistleGain += (t.windWhistleGain - this.#windWhistleGain) * blockAlpha;
    this.#waterGainL += (t.waterGainL - this.#waterGainL) * blockAlpha;
    this.#waterGainR += (t.waterGainR - this.#waterGainR) * blockAlpha;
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

    const lapRaw =
      0.5 +
      0.32 * Math.sin(TWO_PI * 0.21 * timeS + 0.4) +
      0.18 * Math.sin(TWO_PI * 0.137 * timeS + 2.1);
    const lapPulse = 0.14 + 0.86 * lapRaw * lapRaw;
    const waterEnv = lapPulse + (1 - lapPulse) * this.#waterFlow;
    const waterFreqMod = 0.72 + 0.28 * waterEnv;

    const sr = this.sampleRate;
    const maxFc = sr * 0.45;
    const wbFc = clamp(this.#windBodyHz * gustFreq, Math.min(20, maxFc), maxFc);
    const wwFc = clamp(this.#windWhistleHz * gustFreq, Math.min(20, maxFc), maxFc);
    const wwQ =
      Number.isFinite(this.#windWhistleQ) && this.#windWhistleQ > 0.5 ? this.#windWhistleQ : 0.5;
    const watFc = clamp(this.#waterHz * waterFreqMod, Math.min(20, maxFc), maxFc);

    const hasRight = right !== null;
    const mono = t.mono || !hasRight;
    const tWatL = hasRight
      ? t.waterGainL * waterEnv
      : Math.hypot(t.waterGainL, t.waterGainR) * Math.SQRT1_2 * waterEnv;
    const tWatR = hasRight ? t.waterGainR * waterEnv : tWatL;

    k.configureBand1(0, sr, {
      cutoffHz: wbFc,
      q: 0.85,
      lpW: 1,
      targetEnv: t.windBodyGain * gustAmp,
      alpha,
      panL: 1,
      panR: 0,
    });
    k.configureBand1(1, sr, {
      cutoffHz: wbFc,
      q: 0.85,
      lpW: 1,
      targetEnv: t.windBodyGain * gustAmp,
      alpha,
      panL: 0,
      panR: 1,
    });
    k.configureBand1(2, sr, {
      cutoffHz: watFc,
      q: 0.72,
      lpW: 1,
      targetEnv: tWatL,
      alpha,
      panL: 1,
      panR: 0,
    });
    k.configureBand1(3, sr, {
      cutoffHz: watFc,
      q: 0.72,
      lpW: 1,
      targetEnv: tWatR,
      alpha,
      panL: 0,
      panR: 1,
    });

    const whistleGain = this.#windWhistleGain * gustAmp;
    k.configureBand2(0, sr, {
      cutoffHz: wwFc,
      q: wwQ,
      bpW: 1,
      gain: whistleGain,
      panL: 1,
      panR: 0,
    });
    k.configureBand2(1, sr, {
      cutoffHz: wwFc,
      q: wwQ,
      bpW: 1,
      gain: whistleGain,
      panL: 0,
      panR: 1,
    });

    const masterFc = clamp(this.#masterHz, Math.min(40, maxFc), maxFc);
    k.f32[NSVF_F32_MASTER_LP_ALPHA] =
      masterFc >= maxFc * 0.92 ? 1 : 1 - Math.exp((-TWO_PI * masterFc) / sr);
    k.i32[NSVF_I32_MONO] = mono ? 1 : 0;

    if (count === 128) {
      k.renderBlock(128);
      left.set(k.outL128);
      if (right) right.set(k.outR128);
    } else {
      let done = 0;
      while (done < count) {
        const chunk = Math.min(AMBIENCE_WASM_MAX_CHUNK, count - done);
        k.renderBlock(chunk);
        left.set(k.outL.subarray(0, chunk), done);
        if (right) right.set(k.outR.subarray(0, chunk), done);
        done += chunk;
      }
    }

    this.frames += count;
  }
}
