// Zero-allocation procedural weather acoustics synthesizer: stereo rainfall sheet + 6-slot
// stochastic rain-droplet grain pool (muffled under shelter/submersion) + 8-slot speed-of-sound
// pending thunder delay queue + 2-slot rolling thunderclap synthesizer (`#1189`, `25-audio.md`).
// Hot sample loop accelerates via `<= 4,096 B` zero-import WAT/WASM (`./wasm/runtime.ts`) with
// transparent TypeScript fallback when `WebAssembly` is unavailable.
import { airDensityScale, ringSeedToAudioSeed } from '../ambience/params.ts';
import {
  clamp01,
  clampFinite,
  flushDenormal,
  safeSampleRate,
  TWO_PI,
  writeConstantPowerPan,
} from '../soundscape/dsp.ts';
import {
  computeThunderPropagation,
  DEFAULT_WEATHER_PARAMS,
  emptyWeatherParams,
  MAX_THUNDER_DISTANCE_M,
  sanitizeWeatherParams,
  type WeatherParams,
} from './types.ts';
import {
  createWeatherKernelViews,
  F64_DROP_RATE,
  F64_OPEN_RAIN_ENV,
  F64_RAIN_GAIN,
  F64_RAIN_GAIN_PARAM,
  F64_RAIN_INTENSITY,
  F64_SAMPLE_RATE,
  F64_SMOOTH_RATE,
  F64_TARGET_RAIN_GAIN,
  I32_ACTIVE_DROPS,
  I32_ACTIVE_THUNDER,
  I32_HAS_RIGHT,
  I32_MONO,
  I32_NEXT_DROP_SAMPLES,
  I32_RAIN_ACTIVE,
  I32_RAIN_NOISE_L,
  I32_RAIN_NOISE_R,
  I32_RNG,
  I32_THUNDER_ACTIVE,
  I32_THUNDER_RNG,
  I32_TOTAL_DROPS,
  SVF_RAIN_BAND_L,
  SVF_RAIN_BAND_R,
  SVF_RAIN_SHELTER_L,
  SVF_RAIN_SHELTER_R,
  SVF_STRIDE_F64,
  SVF_TH_AIR_0,
  SVF_TH_SUB_0,
  WEATHER_KERNEL_MAX_BLOCK,
  type WeatherKernelViews,
} from './wasm/runtime.ts';

const DROP_SLOTS = 6;
const PENDING_THUNDER_SLOTS = 8;
const THUNDER_VOICES = 2;
const PEAK_CEILING = 0.9;
const SMOOTH_S = 0.12;

function softLimit(raw: number): number {
  if (raw === 0) return 0;
  const abs = raw < 0 ? -raw : raw;
  const limited = (PEAK_CEILING * raw) / (PEAK_CEILING + abs);
  const flushed = flushDenormal(limited);
  return flushed === 0 ? 0 : flushed;
}

/**
 * Allocation-free rain-droplet + speed-of-sound rolling thunder synthesizer.
 * Runs identically in the AudioWorklet and offline Node tests.
 */
export class WeatherVoice {
  readonly sampleRate: number;
  readonly seed: number;
  frames = 0;

  readonly #k: WeatherKernelViews;
  readonly #sanitized: WeatherParams = emptyWeatherParams();
  readonly #panScratch = new Float32Array(2);
  readonly #smoothRate: number;

  // Fixed pre-allocated 8-slot speed-of-sound delayed thunder queue (block-rate control).
  readonly #qActive = new Uint8Array(PENDING_THUNDER_SLOTS);
  readonly #qDelaySamples = new Int32Array(PENDING_THUNDER_SLOTS);
  readonly #qDistM = new Float32Array(PENDING_THUNDER_SLOTS);
  readonly #qPan = new Float32Array(PENDING_THUNDER_SLOTS);
  readonly #qIntensity = new Float32Array(PENDING_THUNDER_SLOTS);
  #pendingThunder = 0;
  #totalThunderArrived = 0;

  // Last arrived strike metadata (polled without allocating by worklet to notify captions).
  #arrivalSeq = 0;
  #lastArrivalDistM = 0;
  #lastArrivalPan = 0;
  #lastArrivalIntensity = 0;

  // Smoothed continuous rain filter cutoffs.
  #rainCutoffHz = 2200;
  #shelterCutoffHz = 12_000;
  #lastRainCutoffHz = -1;
  #lastShelterCutoffHz = -1;
  #rainWasActive = false;

  constructor(
    sampleRate: number,
    seed: bigint | number = 0x9e37_79b9,
    initialParams: Readonly<Partial<WeatherParams>> = DEFAULT_WEATHER_PARAMS,
  ) {
    const sr = safeSampleRate(sampleRate);
    this.sampleRate = sr;
    const s = ringSeedToAudioSeed(seed);
    this.seed = s;
    sanitizeWeatherParams(initialParams, this.#sanitized);

    const k = createWeatherKernelViews();
    this.#k = k;
    k.rngU32[I32_RNG] = (s ^ 0x3c6e_f372) >>> 0 || 1;
    k.rngU32[I32_RAIN_NOISE_L] = (s ^ 0xa54f_f53a) >>> 0 || 1;
    k.rngU32[I32_RAIN_NOISE_R] = (s ^ 0x510e_527f) >>> 0 || 1;
    k.rngU32[I32_THUNDER_RNG] = (s ^ 0x9b05_688c) >>> 0 || 1;
    k.scalI32[I32_NEXT_DROP_SAMPLES] = -1;

    this.#smoothRate = 1 - Math.exp(-1 / (SMOOTH_S * sr));
    k.scalF64[F64_SMOOTH_RATE] = this.#smoothRate;
    k.scalF64[F64_SAMPLE_RATE] = sr;

    const initAir = Math.min(
      1.25,
      airDensityScale(
        this.#sanitized.airDensity,
        this.#sanitized.heightM,
        this.#sanitized.airThicknessM,
      ),
    );
    const open = initAir * (1 - 0.82 * this.#sanitized.submerged);
    k.scalF64[F64_RAIN_GAIN] =
      this.#sanitized.rainIntensity > 0
        ? 0.22 * this.#sanitized.rainIntensity * open * this.#sanitized.rainGain
        : 0;
  }

  get activeDrops(): number {
    return this.#k.scalI32[I32_ACTIVE_DROPS] ?? 0;
  }

  get totalDropsTriggered(): number {
    return this.#k.scalI32[I32_TOTAL_DROPS] ?? 0;
  }

  get pendingThunderCount(): number {
    return this.#pendingThunder;
  }

  get activeThunderVoices(): number {
    return this.#k.scalI32[I32_ACTIVE_THUNDER] ?? 0;
  }

  get totalThunderArrived(): number {
    return this.#totalThunderArrived;
  }

  get arrivalSeq(): number {
    return this.#arrivalSeq;
  }

  get lastArrivalDistM(): number {
    return this.#lastArrivalDistM;
  }

  get lastArrivalPan(): number {
    return this.#lastArrivalPan;
  }

  get lastArrivalIntensity(): number {
    return this.#lastArrivalIntensity;
  }

  #nextU32(rngIdx: number): number {
    let x = this.#k.rngU32[rngIdx] ?? 1;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    const u = x >>> 0;
    this.#k.rngU32[rngIdx] = u;
    return u;
  }

  #nextSigned(rngIdx: number): number {
    return this.#nextU32(rngIdx) / 2147483648 - 1;
  }

  #nextUnit(rngIdx: number): number {
    return this.#nextU32(rngIdx) / 4294967296;
  }

  #setSvf(svfIdx: number, cutoffHz: number, q: number, sampleRate: number): void {
    const sr = safeSampleRate(sampleRate);
    const maxFc = sr * 0.45;
    const minFc = Math.min(20, maxFc);
    const fc = clampFinite(cutoffHz, minFc, maxFc, Math.min(1000, maxFc));
    const safeQ = clampFinite(q, 0.5, 40, Math.SQRT1_2);
    const g = Math.tan((Math.PI * fc) / sr);
    const a1 = 1 / (1 + g * (g + 1 / safeQ));
    const a2 = g * a1;
    const base = svfIdx * SVF_STRIDE_F64;
    const svf = this.#k.svfF64;
    svf[base + 2] = a1;
    svf[base + 3] = a2;
    svf[base + 4] = g * a2;
  }

  #stepSvf(svfIdx: number, input: number, lowpass: boolean): number {
    const x = Number.isFinite(input) ? input : 0;
    const base = svfIdx * SVF_STRIDE_F64;
    const svf = this.#k.svfF64;
    const ic1 = svf[base] ?? 0;
    const ic2 = svf[base + 1] ?? 0;
    const a1 = svf[base + 2] ?? 0;
    const a2 = svf[base + 3] ?? 0;
    const a3 = svf[base + 4] ?? 0;
    const v3 = x - ic2;
    const v1 = a1 * ic1 + a2 * v3;
    const v2 = ic2 + a2 * ic1 + a3 * v3;
    svf[base] = 2 * v1 - ic1;
    svf[base + 1] = 2 * v2 - ic2;
    return lowpass ? v2 : v1;
  }

  #resetSvf(svfIdx: number): void {
    const base = svfIdx * SVF_STRIDE_F64;
    const svf = this.#k.svfF64;
    svf[base] = 0;
    svf[base + 1] = 0;
  }

  #flushSvf(svfIdx: number): void {
    const base = svfIdx * SVF_STRIDE_F64;
    const svf = this.#k.svfF64;
    svf[base] = flushDenormal(svf[base] ?? 0);
    svf[base + 1] = flushDenormal(svf[base + 1] ?? 0);
  }

  /**
   * Queues a lightning flash at `distanceM` metres away; the thunderclap will sound after
   * `distanceM / 343` seconds (`docs/design/25-audio.md`). Zero heap allocations.
   */
  scheduleStrike(distanceM: number, pan = 0, intensity = 0.85): void {
    if (!Number.isFinite(distanceM) || distanceM < 0 || distanceM > MAX_THUNDER_DISTANCE_M) return;
    const safePan = clampFinite(pan, -1, 1, 0);
    const safeInt = clampFinite(intensity, 0.1, 1, 0.85);
    const delaySamples = Math.max(0, Math.round((distanceM / 343) * this.sampleRate));

    let slot = -1;
    let farthest = 0;
    let maxDelay = -1;
    for (let i = 0; i < PENDING_THUNDER_SLOTS; i++) {
      if (this.#qActive[i] === 0) {
        slot = i;
        break;
      }
      const d = this.#qDelaySamples[i] ?? 0;
      if (d > maxDelay) {
        maxDelay = d;
        farthest = i;
      }
    }
    if (slot < 0) slot = farthest;

    if (this.#qActive[slot] === 0) this.#pendingThunder++;
    this.#qActive[slot] = 1;
    this.#qDelaySamples[slot] = delaySamples;
    this.#qDistM[slot] = distanceM;
    this.#qPan[slot] = safePan;
    this.#qIntensity[slot] = safeInt;
  }

  #triggerThunderVoice(
    distanceM: number,
    pan: number,
    intensity: number,
    p: Readonly<WeatherParams>,
  ): void {
    const prop = computeThunderPropagation(distanceM, p.airDensity, p.heightM, p.airThicknessM);
    const effAtten = prop.attenuation * (1 - 0.55 * p.submerged) * p.thunderGain;
    if (effAtten <= 1e-5) return;

    const k = this.#k;
    let slot = -1;
    let oldest = 0;
    let maxAge = -1;
    for (let i = 0; i < THUNDER_VOICES; i++) {
      if (k.thActive[i] === 0) {
        slot = i;
        break;
      }
      const a = k.thAge[i] ?? 0;
      if (a > maxAge) {
        maxAge = a;
        oldest = i;
      }
    }
    if (slot < 0) slot = oldest;

    const sr = this.sampleRate;
    const totalSamples = Math.max(128, Math.round(prop.durationS * sr));
    k.thActive[slot] = 1;
    k.thAge[slot] = 0;
    k.thTotal[slot] = totalSamples;
    k.thCrackEnv[slot] = prop.crackMix * effAtten * intensity * 0.95;
    k.thCrackDecay[slot] = Math.exp(-5.0 / (0.14 * sr));
    k.thRumbleGain[slot] = effAtten * intensity * 0.92;
    k.thModPhaseA[slot] = this.#nextUnit(I32_RNG) * TWO_PI;
    k.thModPhaseB[slot] = this.#nextUnit(I32_RNG) * TWO_PI;
    k.thModIncA[slot] = (TWO_PI * (1.1 + 1.4 * this.#nextUnit(I32_RNG))) / sr;
    k.thModIncB[slot] = (TWO_PI * (2.6 + 2.8 * this.#nextUnit(I32_RNG))) / sr;

    writeConstantPowerPan(pan, false, this.#panScratch, 0);
    k.thPanL[slot] = this.#panScratch[0] ?? Math.SQRT1_2;
    k.thPanR[slot] = this.#panScratch[1] ?? Math.SQRT1_2;

    this.#resetSvf(SVF_TH_SUB_0 + slot);
    this.#setSvf(SVF_TH_SUB_0 + slot, 58 + 38 * prop.crackMix, 1.4, sr);
    this.#resetSvf(SVF_TH_AIR_0 + slot);
    const shelterCutoff = prop.cutoffHz * (1 - 0.55 * p.shelter);
    this.#setSvf(SVF_TH_AIR_0 + slot, Math.max(85, shelterCutoff), Math.SQRT1_2, sr);

    k.scalI32[I32_ACTIVE_THUNDER] = Math.min(
      THUNDER_VOICES,
      (k.scalI32[I32_ACTIVE_THUNDER] ?? 0) + 1,
    );
    this.#totalThunderArrived++;
    this.#arrivalSeq++;
    this.#lastArrivalDistM = distanceM;
    this.#lastArrivalPan = pan;
    this.#lastArrivalIntensity = clamp01(intensity * prop.attenuation);
  }

  #scheduleNextDrop(rainRate: number): void {
    const r = clamp01(rainRate);
    if (r <= 0.02) {
      this.#k.scalI32[I32_NEXT_DROP_SAMPLES] = -1;
      return;
    }
    const minS = 0.006 + 0.045 * (1 - r);
    const maxS = 0.022 + 0.14 * (1 - r);
    const waitS = minS + (maxS - minS) * this.#nextUnit(I32_RNG);
    this.#k.scalI32[I32_NEXT_DROP_SAMPLES] = Math.max(32, Math.round(waitS * this.sampleRate));
  }

  #spawnDrop(rainIntensity: number, mono: boolean): void {
    const k = this.#k;
    let slot = -1;
    let quietest = 0;
    let quietVal = 2;
    for (let i = 0; i < DROP_SLOTS; i++) {
      if (k.dropActive[i] === 0) {
        slot = i;
        break;
      }
      const e = k.dropEnv[i] ?? 0;
      if (e < quietVal) {
        quietVal = e;
        quietest = i;
      }
    }
    if (slot < 0) slot = quietest;

    const baseHz = 950 + 3400 * this.#nextUnit(I32_RNG);
    const durS = 0.004 + 0.007 * this.#nextUnit(I32_RNG);
    const pan = (this.#nextUnit(I32_RNG) * 2 - 1) * 0.92;
    writeConstantPowerPan(pan, mono, this.#panScratch, 0);

    k.dropActive[slot] = 1;
    k.dropPhase[slot] = 0;
    k.dropFreqHz[slot] = baseHz;
    k.dropEnv[slot] = (0.08 + 0.14 * this.#nextUnit(I32_RNG)) * (0.45 + 0.55 * rainIntensity);
    k.dropDecay[slot] = Math.exp(-5.0 / (durS * this.sampleRate));
    k.dropGainL[slot] = this.#panScratch[0] ?? Math.SQRT1_2;
    k.dropGainR[slot] = this.#panScratch[1] ?? Math.SQRT1_2;
    k.scalI32[I32_TOTAL_DROPS] = (k.scalI32[I32_TOTAL_DROPS] ?? 0) + 1;
  }

  /** Pure-TypeScript per-sample fallback used when `WebAssembly` is disabled or unavailable. */
  #renderBlockTs(
    left: Float32Array,
    right: Float32Array | null,
    count: number,
    rainActive: boolean,
    thunderActive: boolean,
    targetRainGain: number,
    openRainEnv: number,
    dropRate: number,
    p: Readonly<WeatherParams>,
    mono: boolean,
    hasRight: boolean,
  ): void {
    const k = this.#k;
    const sr = this.sampleRate;
    const twoPiOverSr = TWO_PI / sr;
    const smooth = this.#smoothRate;
    let rainG = k.scalF64[F64_RAIN_GAIN] ?? 0;

    for (let i = 0; i < count; i++) {
      rainG += (targetRainGain - rainG) * smooth;
      let mixL = 0;
      let mixR = 0;

      if (rainActive) {
        let rL = this.#stepSvf(SVF_RAIN_BAND_L, this.#nextSigned(I32_RAIN_NOISE_L), false) * rainG;
        let rR = this.#stepSvf(SVF_RAIN_BAND_R, this.#nextSigned(I32_RAIN_NOISE_R), false) * rainG;

        const nextDrop = k.scalI32[I32_NEXT_DROP_SAMPLES] ?? -1;
        if (nextDrop >= 0) {
          const rem = nextDrop - 1;
          k.scalI32[I32_NEXT_DROP_SAMPLES] = rem;
          if (rem <= 0) {
            this.#spawnDrop(p.rainIntensity, mono);
            this.#scheduleNextDrop(dropRate);
          }
        }

        let dL = 0;
        let dR = 0;
        let dAlive = 0;
        for (let d = 0; d < DROP_SLOTS; d++) {
          if (k.dropActive[d] === 0) continue;
          const env = k.dropEnv[d] ?? 0;
          if (env < 1e-5) {
            k.dropActive[d] = 0;
            continue;
          }
          dAlive++;
          const freq = k.dropFreqHz[d] ?? 1800;
          let phase = (k.dropPhase[d] ?? 0) + freq * twoPiOverSr;
          if (phase >= TWO_PI) phase -= TWO_PI;
          k.dropPhase[d] = phase;
          k.dropFreqHz[d] = Math.min(sr * 0.42, freq * 1.0012);
          k.dropEnv[d] = env * (k.dropDecay[d] ?? 0.98);
          const sDrop = Math.sin(phase) * env;
          dL += sDrop * (k.dropGainL[d] ?? Math.SQRT1_2);
          dR += sDrop * (k.dropGainR[d] ?? Math.SQRT1_2);
        }
        k.scalI32[I32_ACTIVE_DROPS] = dAlive;

        const dropScale = openRainEnv * p.rainGain;
        rL = this.#stepSvf(SVF_RAIN_SHELTER_L, rL + dL * dropScale, true);
        rR = this.#stepSvf(SVF_RAIN_SHELTER_R, rR + dR * dropScale, true);
        if (mono) {
          const rm = (rL + rR) * Math.SQRT1_2;
          mixL += rm;
          mixR += rm;
        } else {
          mixL += rL;
          mixR += rR;
        }
      }

      if (thunderActive) {
        let tAlive = 0;
        for (let v = 0; v < THUNDER_VOICES; v++) {
          if (k.thActive[v] === 0) continue;
          const age = k.thAge[v] ?? 0;
          const total = k.thTotal[v] ?? 1;
          if (age >= total) {
            k.thActive[v] = 0;
            this.#resetSvf(SVF_TH_SUB_0 + v);
            this.#resetSvf(SVF_TH_AIR_0 + v);
            continue;
          }
          tAlive++;
          k.thAge[v] = age + 1;

          const norm = age / total;
          const atk = age < 320 ? 0.5 - 0.5 * Math.cos((Math.PI * age) / 320) : 1;
          const decayEnv = (1 - norm) * (1 - norm);

          let mA = (k.thModPhaseA[v] ?? 0) + (k.thModIncA[v] ?? 0);
          if (mA >= TWO_PI) mA -= TWO_PI;
          k.thModPhaseA[v] = mA;
          let mB = (k.thModPhaseB[v] ?? 0) + (k.thModIncB[v] ?? 0);
          if (mB >= TWO_PI) mB -= TWO_PI;
          k.thModPhaseB[v] = mB;

          const roll = 0.58 + 0.26 * Math.sin(mA) + 0.16 * Math.sin(mB);
          const white = this.#nextSigned(I32_THUNDER_RNG);
          const sub = this.#stepSvf(SVF_TH_SUB_0 + v, white, false);
          const crackEnv = k.thCrackEnv[v] ?? 0;
          k.thCrackEnv[v] = crackEnv * (k.thCrackDecay[v] ?? 0.99);

          const rawThunder =
            (sub * 1.9 + white * 0.42) * decayEnv * roll * (k.thRumbleGain[v] ?? 0) +
            white * crackEnv;
          const shaped = this.#stepSvf(SVF_TH_AIR_0 + v, rawThunder, true) * atk;

          if (mono) {
            const tm = shaped * Math.SQRT1_2;
            mixL += tm;
            mixR += tm;
          } else {
            mixL += shaped * (k.thPanL[v] ?? Math.SQRT1_2);
            mixR += shaped * (k.thPanR[v] ?? Math.SQRT1_2);
          }
        }
        k.scalI32[I32_ACTIVE_THUNDER] = tAlive;
      }

      const outL = softLimit(mixL);
      left[i] = outL;
      if (hasRight && right) {
        right[i] = mono ? outL : softLimit(mixR);
      }
    }

    if (rainActive) {
      this.#flushSvf(SVF_RAIN_BAND_L);
      this.#flushSvf(SVF_RAIN_BAND_R);
      this.#flushSvf(SVF_RAIN_SHELTER_L);
      this.#flushSvf(SVF_RAIN_SHELTER_R);
    }
    if (thunderActive) {
      for (let v = 0; v < THUNDER_VOICES; v++) {
        if (k.thActive[v] === 1) {
          this.#flushSvf(SVF_TH_SUB_0 + v);
          this.#flushSvf(SVF_TH_AIR_0 + v);
        }
      }
    }
    k.scalF64[F64_RAIN_GAIN] = targetRainGain === 0 && rainG < 1e-6 ? 0 : flushDenormal(rainG);
  }

  /**
   * Renders `n` stereo/mono frames into `left` (and `right` when non-null) with zero heap
   * allocations, exact `0` idle/vacuum silence, and soft-limited output in `[-0.9, 0.9]`.
   */
  render(
    left: Float32Array,
    right: Float32Array | null,
    n: number,
    params: Readonly<Partial<WeatherParams>> = DEFAULT_WEATHER_PARAMS,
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

    const k = this.#k;
    const p = sanitizeWeatherParams(params, this.#sanitized);
    const airScale = Math.min(1.25, airDensityScale(p.airDensity, p.heightM, p.airThicknessM));
    const sr = this.sampleRate;

    if (this.#pendingThunder > 0) {
      let remPending = 0;
      for (let i = 0; i < PENDING_THUNDER_SLOTS; i++) {
        if (this.#qActive[i] === 0) continue;
        const nextDelay = (this.#qDelaySamples[i] ?? 0) - count;
        if (nextDelay <= 0) {
          this.#qActive[i] = 0;
          this.#triggerThunderVoice(
            this.#qDistM[i] ?? 0,
            this.#qPan[i] ?? 0,
            this.#qIntensity[i] ?? 0.85,
            p,
          );
        } else {
          this.#qDelaySamples[i] = nextDelay;
          remPending++;
        }
      }
      this.#pendingThunder = remPending;
    }

    const openRainEnv = airScale * (1 - 0.82 * p.submerged) * (1 - 0.68 * p.shelter);
    const targetRainGain =
      p.rainIntensity > 0.005 ? 0.24 * p.rainIntensity * openRainEnv * p.rainGain : 0;
    const rainG = k.scalF64[F64_RAIN_GAIN] ?? 0;
    const rainActive =
      rainG > 1e-6 || targetRainGain > 1e-6 || (k.scalI32[I32_ACTIVE_DROPS] ?? 0) > 0;
    const thunderActive = (k.scalI32[I32_ACTIVE_THUNDER] ?? 0) > 0;

    // Fast exact-silence path when completely idle or in vacuum.
    if ((!rainActive && !thunderActive) || airScale <= 0) {
      if (this.#rainWasActive) {
        this.#resetSvf(SVF_RAIN_BAND_L);
        this.#resetSvf(SVF_RAIN_BAND_R);
        this.#resetSvf(SVF_RAIN_SHELTER_L);
        this.#resetSvf(SVF_RAIN_SHELTER_R);
        this.#lastRainCutoffHz = -1;
        this.#lastShelterCutoffHz = -1;
        this.#rainWasActive = false;
      }
      if (!rainActive) {
        k.scalI32[I32_NEXT_DROP_SAMPLES] = -1;
      }
      if (airScale <= 0) {
        k.scalF64[F64_RAIN_GAIN] = 0;
        k.dropActive.fill(0);
        k.scalI32[I32_ACTIVE_DROPS] = 0;
        k.scalI32[I32_NEXT_DROP_SAMPLES] = -1;
        k.thActive.fill(0);
        k.scalI32[I32_ACTIVE_THUNDER] = 0;
        for (let v = 0; v < THUNDER_VOICES; v++) {
          this.#resetSvf(SVF_TH_SUB_0 + v);
          this.#resetSvf(SVF_TH_AIR_0 + v);
        }
      }
      left.fill(0, 0, count);
      if (right) right.fill(0, 0, count);
      this.frames += count;
      return;
    }

    const blockAlpha = 1 - (1 - this.#smoothRate) ** count;
    const targetRainHz = 1100 + 2700 * p.rainIntensity;
    const targetShelterHz = Math.max(
      280,
      (12_000 * (1 - 0.86 * p.shelter) + 360 * p.shelter) * (1 - 0.88 * p.submerged),
    );
    this.#rainCutoffHz += (targetRainHz - this.#rainCutoffHz) * blockAlpha;
    this.#shelterCutoffHz += (targetShelterHz - this.#shelterCutoffHz) * blockAlpha;

    if (rainActive) {
      if (this.#lastRainCutoffHz < 0 || Math.abs(this.#rainCutoffHz - this.#lastRainCutoffHz) > 1) {
        this.#lastRainCutoffHz = this.#rainCutoffHz;
        this.#setSvf(SVF_RAIN_BAND_L, this.#rainCutoffHz, 0.72, sr);
        this.#setSvf(SVF_RAIN_BAND_R, this.#rainCutoffHz * 1.07, 0.72, sr);
      }
      if (
        this.#lastShelterCutoffHz < 0 ||
        Math.abs(this.#shelterCutoffHz - this.#lastShelterCutoffHz) > 1
      ) {
        this.#lastShelterCutoffHz = this.#shelterCutoffHz;
        this.#setSvf(SVF_RAIN_SHELTER_L, this.#shelterCutoffHz, Math.SQRT1_2, sr);
        this.#setSvf(SVF_RAIN_SHELTER_R, this.#shelterCutoffHz, Math.SQRT1_2, sr);
      }
      this.#rainWasActive = true;
    } else if (this.#rainWasActive) {
      this.#resetSvf(SVF_RAIN_BAND_L);
      this.#resetSvf(SVF_RAIN_BAND_R);
      this.#resetSvf(SVF_RAIN_SHELTER_L);
      this.#resetSvf(SVF_RAIN_SHELTER_R);
      this.#lastRainCutoffHz = -1;
      this.#lastShelterCutoffHz = -1;
      this.#rainWasActive = false;
    }

    const dropRate = targetRainGain > 1e-5 ? p.rainIntensity * (1 - 0.75 * p.shelter) : 0;
    if (dropRate > 0.02 && (k.scalI32[I32_NEXT_DROP_SAMPLES] ?? -1) < 0) {
      this.#scheduleNextDrop(dropRate);
    } else if (dropRate <= 0.02) {
      k.scalI32[I32_NEXT_DROP_SAMPLES] = -1;
    }

    const hasRight = right !== null;
    const mono = p.mono || !hasRight;

    const renderBlock = k.renderBlock;
    const outL = k.outL;
    const outR = k.outR;
    if (renderBlock && outL && outR) {
      k.scalI32[I32_RAIN_ACTIVE] = rainActive ? 1 : 0;
      k.scalI32[I32_THUNDER_ACTIVE] = thunderActive ? 1 : 0;
      k.scalI32[I32_MONO] = mono ? 1 : 0;
      k.scalI32[I32_HAS_RIGHT] = hasRight ? 1 : 0;
      k.scalF64[F64_TARGET_RAIN_GAIN] = targetRainGain;
      k.scalF64[F64_OPEN_RAIN_ENV] = openRainEnv;
      k.scalF64[F64_RAIN_GAIN_PARAM] = p.rainGain;
      k.scalF64[F64_RAIN_INTENSITY] = p.rainIntensity;
      k.scalF64[F64_DROP_RATE] = dropRate;

      let offset = 0;
      while (offset < count) {
        const rem = count - offset;
        const chunk = Math.min(rem, WEATHER_KERNEL_MAX_BLOCK);
        const flushEnd = rem <= chunk ? 1 : 0;
        renderBlock(chunk, flushEnd);
        for (let i = 0; i < chunk; i++) {
          left[offset + i] = outL[i] ?? 0;
        }
        if (hasRight && right) {
          for (let i = 0; i < chunk; i++) {
            right[offset + i] = outR[i] ?? 0;
          }
        }
        offset += chunk;
      }
    } else {
      this.#renderBlockTs(
        left,
        right,
        count,
        rainActive,
        thunderActive,
        targetRainGain,
        openRainEnv,
        dropRate,
        p,
        mono,
        hasRight,
      );
    }

    this.frames += count;
  }
}
