// Zero-allocation procedural weather acoustics synthesizer: stereo rainfall sheet + 6-slot
// stochastic rain-droplet grain pool (muffled under shelter/submersion) + 8-slot speed-of-sound
// pending thunder delay queue + 2-slot rolling thunderclap synthesizer (`#1189`, `25-audio.md`).
import { airDensityScale, ringSeedToAudioSeed } from '../ambience/params.ts';
import {
  clamp01,
  clampFinite,
  flushDenormal,
  safeSampleRate,
  TptSvf,
  TWO_PI,
  writeConstantPowerPan,
  XorShift32,
} from '../soundscape/dsp.ts';
import {
  computeThunderPropagation,
  DEFAULT_WEATHER_PARAMS,
  emptyWeatherParams,
  MAX_THUNDER_DISTANCE_M,
  sanitizeWeatherParams,
  type WeatherParams,
} from './types.ts';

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

  readonly #sanitized: WeatherParams = emptyWeatherParams();
  readonly #rng: XorShift32;
  readonly #rainNoiseL: XorShift32;
  readonly #rainNoiseR: XorShift32;
  readonly #thunderRng: XorShift32;
  readonly #panScratch = new Float32Array(2);
  readonly #smoothRate: number;

  // Stereo rain sheet SVFs + shelter master lowpass.
  readonly #rainBandL = new TptSvf();
  readonly #rainBandR = new TptSvf();
  readonly #rainShelterLpL = new TptSvf();
  readonly #rainShelterLpR = new TptSvf();

  // Fixed pre-allocated 6-slot stochastic rain-droplet grain pool.
  readonly #dropActive = new Uint8Array(DROP_SLOTS);
  readonly #dropPhase = new Float64Array(DROP_SLOTS);
  readonly #dropFreqHz = new Float64Array(DROP_SLOTS);
  readonly #dropEnv = new Float64Array(DROP_SLOTS);
  readonly #dropDecay = new Float64Array(DROP_SLOTS);
  readonly #dropGainL = new Float32Array(DROP_SLOTS);
  readonly #dropGainR = new Float32Array(DROP_SLOTS);
  #nextDropSamples = -1;
  #activeDrops = 0;
  #totalDrops = 0;

  // Fixed pre-allocated 8-slot speed-of-sound delayed thunder queue.
  readonly #qActive = new Uint8Array(PENDING_THUNDER_SLOTS);
  readonly #qDelaySamples = new Int32Array(PENDING_THUNDER_SLOTS);
  readonly #qDistM = new Float32Array(PENDING_THUNDER_SLOTS);
  readonly #qPan = new Float32Array(PENDING_THUNDER_SLOTS);
  readonly #qIntensity = new Float32Array(PENDING_THUNDER_SLOTS);
  #pendingThunder = 0;

  // Fixed pre-allocated 2-slot rolling thunderclap synthesizer.
  readonly #thActive = new Uint8Array(THUNDER_VOICES);
  readonly #thAge = new Int32Array(THUNDER_VOICES);
  readonly #thTotal = new Int32Array(THUNDER_VOICES);
  readonly #thCrackEnv = new Float64Array(THUNDER_VOICES);
  readonly #thCrackDecay = new Float64Array(THUNDER_VOICES);
  readonly #thRumbleGain = new Float64Array(THUNDER_VOICES);
  readonly #thModPhaseA = new Float64Array(THUNDER_VOICES);
  readonly #thModPhaseB = new Float64Array(THUNDER_VOICES);
  readonly #thModIncA = new Float64Array(THUNDER_VOICES);
  readonly #thModIncB = new Float64Array(THUNDER_VOICES);
  readonly #thPanL = new Float32Array(THUNDER_VOICES);
  readonly #thPanR = new Float32Array(THUNDER_VOICES);
  readonly #thSubSvf: readonly TptSvf[];
  readonly #thAirLp: readonly TptSvf[];
  #activeThunder = 0;
  #totalThunderArrived = 0;

  // Last arrived strike metadata (polled without allocating by worklet to notify captions).
  #arrivalSeq = 0;
  #lastArrivalDistM = 0;
  #lastArrivalPan = 0;
  #lastArrivalIntensity = 0;

  // Smoothed continuous rain parameters.
  #rainGain: number;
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

    this.#rng = new XorShift32(s ^ 0x3c6e_f372);
    this.#rainNoiseL = new XorShift32(s ^ 0xa54f_f53a);
    this.#rainNoiseR = new XorShift32(s ^ 0x510e_527f);
    this.#thunderRng = new XorShift32(s ^ 0x9b05_688c);
    this.#smoothRate = 1 - Math.exp(-1 / (SMOOTH_S * sr));

    this.#thSubSvf = [new TptSvf(), new TptSvf()];
    this.#thAirLp = [new TptSvf(), new TptSvf()];

    const initAir = Math.min(
      1.25,
      airDensityScale(
        this.#sanitized.airDensity,
        this.#sanitized.heightM,
        this.#sanitized.airThicknessM,
      ),
    );
    const open = initAir * (1 - 0.82 * this.#sanitized.submerged);
    this.#rainGain =
      this.#sanitized.rainIntensity > 0
        ? 0.22 * this.#sanitized.rainIntensity * open * this.#sanitized.rainGain
        : 0;
  }

  get activeDrops(): number {
    return this.#activeDrops;
  }

  get totalDropsTriggered(): number {
    return this.#totalDrops;
  }

  get pendingThunderCount(): number {
    return this.#pendingThunder;
  }

  get activeThunderVoices(): number {
    return this.#activeThunder;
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

    let slot = -1;
    let oldest = 0;
    let maxAge = -1;
    for (let i = 0; i < THUNDER_VOICES; i++) {
      if (this.#thActive[i] === 0) {
        slot = i;
        break;
      }
      const a = this.#thAge[i] ?? 0;
      if (a > maxAge) {
        maxAge = a;
        oldest = i;
      }
    }
    if (slot < 0) slot = oldest;

    const sr = this.sampleRate;
    const totalSamples = Math.max(128, Math.round(prop.durationS * sr));
    this.#thActive[slot] = 1;
    this.#thAge[slot] = 0;
    this.#thTotal[slot] = totalSamples;
    this.#thCrackEnv[slot] = prop.crackMix * effAtten * intensity * 0.95;
    this.#thCrackDecay[slot] = Math.exp(-5.0 / (0.14 * sr));
    this.#thRumbleGain[slot] = effAtten * intensity * 0.92;
    this.#thModPhaseA[slot] = this.#rng.nextUnit() * TWO_PI;
    this.#thModPhaseB[slot] = this.#rng.nextUnit() * TWO_PI;
    this.#thModIncA[slot] = (TWO_PI * (1.1 + 1.4 * this.#rng.nextUnit())) / sr;
    this.#thModIncB[slot] = (TWO_PI * (2.6 + 2.8 * this.#rng.nextUnit())) / sr;

    writeConstantPowerPan(pan, false, this.#panScratch, 0);
    this.#thPanL[slot] = this.#panScratch[0] ?? Math.SQRT1_2;
    this.#thPanR[slot] = this.#panScratch[1] ?? Math.SQRT1_2;

    const sub = this.#thSubSvf[slot];
    if (sub) {
      sub.reset();
      sub.set(58 + 38 * prop.crackMix, 1.4, sr);
    }
    const airLp = this.#thAirLp[slot];
    if (airLp) {
      airLp.reset();
      const shelterCutoff = prop.cutoffHz * (1 - 0.55 * p.shelter);
      airLp.set(Math.max(85, shelterCutoff), Math.SQRT1_2, sr);
    }

    this.#activeThunder = Math.min(THUNDER_VOICES, this.#activeThunder + 1);
    this.#totalThunderArrived++;
    this.#arrivalSeq++;
    this.#lastArrivalDistM = distanceM;
    this.#lastArrivalPan = pan;
    this.#lastArrivalIntensity = clamp01(intensity * prop.attenuation);
  }

  #scheduleNextDrop(rainRate: number): void {
    const r = clamp01(rainRate);
    if (r <= 0.02) {
      this.#nextDropSamples = -1;
      return;
    }
    // Faster drop patter as rain intensifies (12–110 ms intervals).
    const minS = 0.006 + 0.045 * (1 - r);
    const maxS = 0.022 + 0.14 * (1 - r);
    const waitS = minS + (maxS - minS) * this.#rng.nextUnit();
    this.#nextDropSamples = Math.max(32, Math.round(waitS * this.sampleRate));
  }

  #spawnDrop(rainIntensity: number, mono: boolean): void {
    let slot = -1;
    let quietest = 0;
    let quietVal = 2;
    for (let i = 0; i < DROP_SLOTS; i++) {
      if (this.#dropActive[i] === 0) {
        slot = i;
        break;
      }
      const e = this.#dropEnv[i] ?? 0;
      if (e < quietVal) {
        quietVal = e;
        quietest = i;
      }
    }
    if (slot < 0) slot = quietest;

    const baseHz = 950 + 3400 * this.#rng.nextUnit();
    const durS = 0.004 + 0.007 * this.#rng.nextUnit();
    const pan = (this.#rng.nextUnit() * 2 - 1) * 0.92;
    writeConstantPowerPan(pan, mono, this.#panScratch, 0);

    this.#dropActive[slot] = 1;
    this.#dropPhase[slot] = 0;
    this.#dropFreqHz[slot] = baseHz;
    this.#dropEnv[slot] = (0.08 + 0.14 * this.#rng.nextUnit()) * (0.45 + 0.55 * rainIntensity);
    this.#dropDecay[slot] = Math.exp(-5.0 / (durS * this.sampleRate));
    this.#dropGainL[slot] = this.#panScratch[0] ?? Math.SQRT1_2;
    this.#dropGainR[slot] = this.#panScratch[1] ?? Math.SQRT1_2;
    this.#totalDrops++;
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
    if (!Number.isFinite(n) || n <= 0) return;
    const count = Math.min(Math.floor(n), left.length, right ? right.length : left.length);
    if (count <= 0) return;

    const p = sanitizeWeatherParams(params, this.#sanitized);
    const airScale = Math.min(1.25, airDensityScale(p.airDensity, p.heightM, p.airThicknessM));
    const sr = this.sampleRate;

    // Advance speed-of-sound delayed thunder queue for this block.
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
    const rainActive = this.#rainGain > 1e-6 || targetRainGain > 1e-6 || this.#activeDrops > 0;
    const thunderActive = this.#activeThunder > 0;

    // Fast exact-silence path when completely idle or in vacuum.
    if ((!rainActive && !thunderActive) || airScale <= 0) {
      if (this.#rainWasActive) {
        this.#rainBandL.reset();
        this.#rainBandR.reset();
        this.#rainShelterLpL.reset();
        this.#rainShelterLpR.reset();
        this.#lastRainCutoffHz = -1;
        this.#lastShelterCutoffHz = -1;
        this.#rainWasActive = false;
      }
      if (!rainActive) {
        this.#nextDropSamples = -1;
      }
      if (airScale <= 0) {
        this.#rainGain = 0;
        this.#dropActive.fill(0);
        this.#activeDrops = 0;
        this.#nextDropSamples = -1;
        this.#thActive.fill(0);
        this.#activeThunder = 0;
        for (let v = 0; v < THUNDER_VOICES; v++) {
          this.#thSubSvf[v]?.reset();
          this.#thAirLp[v]?.reset();
        }
      }
      for (let i = 0; i < count; i++) {
        left[i] = 0;
        if (right) right[i] = 0;
      }
      this.frames += count;
      return;
    }

    const k = this.#smoothRate;
    const blockAlpha = 1 - (1 - k) ** count;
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
        this.#rainBandL.set(this.#rainCutoffHz, 0.72, sr);
        this.#rainBandR.set(this.#rainCutoffHz * 1.07, 0.72, sr);
      }
      if (
        this.#lastShelterCutoffHz < 0 ||
        Math.abs(this.#shelterCutoffHz - this.#lastShelterCutoffHz) > 1
      ) {
        this.#lastShelterCutoffHz = this.#shelterCutoffHz;
        this.#rainShelterLpL.set(this.#shelterCutoffHz, Math.SQRT1_2, sr);
        this.#rainShelterLpR.set(this.#shelterCutoffHz, Math.SQRT1_2, sr);
      }
      this.#rainWasActive = true;
    } else if (this.#rainWasActive) {
      this.#rainBandL.reset();
      this.#rainBandR.reset();
      this.#rainShelterLpL.reset();
      this.#rainShelterLpR.reset();
      this.#lastRainCutoffHz = -1;
      this.#lastShelterCutoffHz = -1;
      this.#rainWasActive = false;
    }

    const dropRate = targetRainGain > 1e-5 ? p.rainIntensity * (1 - 0.75 * p.shelter) : 0;
    if (dropRate > 0.02 && this.#nextDropSamples < 0) {
      this.#scheduleNextDrop(dropRate);
    } else if (dropRate <= 0.02) {
      this.#nextDropSamples = -1;
    }

    const hasRight = right !== null;
    const mono = p.mono || !hasRight;
    const twoPiOverSr = TWO_PI / sr;
    let rainG = this.#rainGain;

    for (let i = 0; i < count; i++) {
      rainG += (targetRainGain - rainG) * k;
      let mixL = 0;
      let mixR = 0;

      // 1. Stereo rainfall sheet + stochastic rain-droplet grains.
      if (rainActive) {
        let rL = this.#rainBandL.stepBand(this.#rainNoiseL.next()) * rainG;
        let rR = this.#rainBandR.stepBand(this.#rainNoiseR.next()) * rainG;

        if (this.#nextDropSamples >= 0) {
          this.#nextDropSamples--;
          if (this.#nextDropSamples <= 0) {
            this.#spawnDrop(p.rainIntensity, mono);
            this.#scheduleNextDrop(dropRate);
          }
        }

        let dL = 0;
        let dR = 0;
        let dAlive = 0;
        for (let d = 0; d < DROP_SLOTS; d++) {
          if (this.#dropActive[d] === 0) continue;
          const env = this.#dropEnv[d] ?? 0;
          if (env < 1e-5) {
            this.#dropActive[d] = 0;
            continue;
          }
          dAlive++;
          const freq = this.#dropFreqHz[d] ?? 1800;
          let phase = (this.#dropPhase[d] ?? 0) + freq * twoPiOverSr;
          if (phase >= TWO_PI) phase -= TWO_PI;
          this.#dropPhase[d] = phase;
          this.#dropFreqHz[d] = Math.min(sr * 0.42, freq * 1.0012);
          this.#dropEnv[d] = env * (this.#dropDecay[d] ?? 0.98);
          const sDrop = Math.sin(phase) * env;
          dL += sDrop * (this.#dropGainL[d] ?? Math.SQRT1_2);
          dR += sDrop * (this.#dropGainR[d] ?? Math.SQRT1_2);
        }
        this.#activeDrops = dAlive;

        const dropScale = openRainEnv * p.rainGain;
        rL = this.#rainShelterLpL.stepLow(rL + dL * dropScale);
        rR = this.#rainShelterLpR.stepLow(rR + dR * dropScale);
        if (mono) {
          const rm = (rL + rR) * Math.SQRT1_2;
          mixL += rm;
          mixR += rm;
        } else {
          mixL += rL;
          mixR += rR;
        }
      }

      // 2. Rolling speed-of-sound thunderclaps (2-slot overlapping pool).
      if (thunderActive) {
        let tAlive = 0;
        for (let v = 0; v < THUNDER_VOICES; v++) {
          if (this.#thActive[v] === 0) continue;
          const age = this.#thAge[v] ?? 0;
          const total = this.#thTotal[v] ?? 1;
          if (age >= total) {
            this.#thActive[v] = 0;
            this.#thSubSvf[v]?.reset();
            this.#thAirLp[v]?.reset();
            continue;
          }
          tAlive++;
          this.#thAge[v] = age + 1;

          const norm = age / total;
          const atk = age < 320 ? 0.5 - 0.5 * Math.cos((Math.PI * age) / 320) : 1;
          const decayEnv = (1 - norm) * (1 - norm);

          let mA = (this.#thModPhaseA[v] ?? 0) + (this.#thModIncA[v] ?? 0);
          if (mA >= TWO_PI) mA -= TWO_PI;
          this.#thModPhaseA[v] = mA;
          let mB = (this.#thModPhaseB[v] ?? 0) + (this.#thModIncB[v] ?? 0);
          if (mB >= TWO_PI) mB -= TWO_PI;
          this.#thModPhaseB[v] = mB;

          // Chaotic multi-reflection sky/terrain roll envelope.
          const roll = 0.58 + 0.26 * Math.sin(mA) + 0.16 * Math.sin(mB);
          const white = this.#thunderRng.next();
          const sub = this.#thSubSvf[v]?.stepBand(white) ?? 0;
          const crackEnv = this.#thCrackEnv[v] ?? 0;
          this.#thCrackEnv[v] = crackEnv * (this.#thCrackDecay[v] ?? 0.99);

          const rawThunder =
            (sub * 1.9 + white * 0.42) * decayEnv * roll * (this.#thRumbleGain[v] ?? 0) +
            white * crackEnv;
          const shaped = (this.#thAirLp[v]?.stepLow(rawThunder) ?? rawThunder) * atk;

          if (mono) {
            const tm = shaped * Math.SQRT1_2;
            mixL += tm;
            mixR += tm;
          } else {
            mixL += shaped * (this.#thPanL[v] ?? Math.SQRT1_2);
            mixR += shaped * (this.#thPanR[v] ?? Math.SQRT1_2);
          }
        }
        this.#activeThunder = tAlive;
      }

      const outL = softLimit(mixL);
      left[i] = outL;
      if (hasRight) {
        right[i] = mono ? outL : softLimit(mixR);
      }
    }

    if (rainActive) {
      this.#rainBandL.flush();
      this.#rainBandR.flush();
      this.#rainShelterLpL.flush();
      this.#rainShelterLpR.flush();
    }
    if (thunderActive) {
      for (let v = 0; v < THUNDER_VOICES; v++) {
        if (this.#thActive[v] === 1) {
          this.#thSubSvf[v]?.flush();
          this.#thAirLp[v]?.flush();
        }
      }
    }
    this.#rainGain = targetRainGain === 0 && rainG < 1e-6 ? 0 : flushDenormal(rainG);
    this.frames += count;
  }
}
