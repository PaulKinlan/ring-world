// Zero-allocation procedural AudioWorklet voice for Wave M6-A/B system-space acoustics
// (`docs/tasks/audio-system-space.md`, `docs/design/25-audio.md`, `29-leaving-the-ring.md`).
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
import { type RingHarmonicPalette, ringPaletteFromSeed } from '../stings/types.ts';
import {
  computeSystemSpaceMixTargets,
  emptySystemSpaceAudioParams,
  emptySystemSpaceMixTargets,
  mergeSystemSpaceAudioParams,
  type SystemSpaceAudioEventKind,
  type SystemSpaceAudioParams,
} from './types.ts';

const MAX_EVENT_SLOTS = 4;
const PARTIALS_PER_EVENT = 4;

const EVENT_CODE_NONE = 0;
const EVENT_CODE_RIM_LAUNCH = 1;
const EVENT_CODE_PLASMA_ENTRY = 2;
const EVENT_CODE_GATE_JUMP = 3;
const EVENT_CODE_DOCK_SEAL = 4;

function eventCode(kind: SystemSpaceAudioEventKind): number {
  switch (kind) {
    case 'rim-launch':
      return EVENT_CODE_RIM_LAUNCH;
    case 'plasma-entry':
      return EVENT_CODE_PLASMA_ENTRY;
    case 'gate-jump':
      return EVENT_CODE_GATE_JUMP;
    case 'dock-seal':
      return EVENT_CODE_DOCK_SEAL;
    default:
      return EVENT_CODE_NONE;
  }
}

export class SystemSpaceVoice {
  readonly #sr: number;
  readonly #dt: number;
  readonly #rng: XorShift32;
  readonly #cabinAirFilter = new TptSvf();
  readonly #plasmaShockFilter = new TptSvf();
  readonly #eventPlasmaFilter = new TptSvf();
  readonly #plasmaRumbleFilter = new TptSvf();
  readonly #panScratch = new Float32Array(2);
  readonly #eventPanScratch = new Float32Array(2);
  readonly #evPanL = new Float32Array(MAX_EVENT_SLOTS);
  readonly #evPanR = new Float32Array(MAX_EVENT_SLOTS);
  readonly #mixTargets = emptySystemSpaceMixTargets();
  readonly #params = emptySystemSpaceAudioParams();

  // Continuous oscillator phases
  #cabinHumPhaseA = 0;
  #cabinHumPhaseB = 0;
  #launchPhaseA = 0;
  #launchPhaseB = 0;
  #launchPulsePhase = 0;

  // Per-sample exponential smoothed envelopes & pitch
  #cabinMixSmooth = 0;
  #launchMixSmooth = 0;
  #plasmaMixSmooth = 0;
  #launchHzSmooth = 54;
  #masterSmooth = 0;

  // Pre-allocated polyphonic one-shot event slots (zero heap allocs inside render)
  readonly #evCode = new Uint8Array(MAX_EVENT_SLOTS);
  readonly #evElapsedS = new Float64Array(MAX_EVENT_SLOTS);
  readonly #evDurationS = new Float64Array(MAX_EVENT_SLOTS);
  readonly #evIntensity = new Float32Array(MAX_EVENT_SLOTS);
  readonly #evPan = new Float32Array(MAX_EVENT_SLOTS);
  readonly #evPartialFreq = new Float64Array(MAX_EVENT_SLOTS * PARTIALS_PER_EVENT);
  readonly #evPartialPhase = new Float64Array(MAX_EVENT_SLOTS * PARTIALS_PER_EVENT);

  #palette: RingHarmonicPalette;
  #activeVoices = 0;
  #totalEvents = 0;

  constructor(
    sampleRate = 48_000,
    seed = 0x9e37_79b9,
    initialParams?: Readonly<Partial<SystemSpaceAudioParams>>,
  ) {
    this.#sr = safeSampleRate(sampleRate);
    this.#dt = 1 / this.#sr;
    this.#rng = new XorShift32(seed >>> 0 || 1);
    this.#palette = ringPaletteFromSeed(seed);
    if (initialParams) mergeSystemSpaceAudioParams(this.#params, initialParams);

    this.#cabinAirFilter.set(320, 1.4, this.#sr);
    this.#plasmaShockFilter.set(840, 2.2, this.#sr);
    this.#eventPlasmaFilter.set(840, 2.2, this.#sr);
    this.#plasmaRumbleFilter.set(220, 0.9, this.#sr);
  }

  get activeVoices(): number {
    return this.#activeVoices;
  }

  get totalEvents(): number {
    return this.#totalEvents;
  }

  get seed(): number {
    return this.#palette.seed;
  }

  setSeed(seed: number): void {
    this.#palette = ringPaletteFromSeed(seed >>> 0);
  }

  triggerEvent(kind: SystemSpaceAudioEventKind, pan = 0, intensity = 0.85): void {
    const code = eventCode(kind);
    if (code === EVENT_CODE_NONE) return;
    const safeIntensity = clamp01(clampFinite(intensity, 0, 1, 0.85));
    if (safeIntensity <= 0) return;
    const safePan = clampFinite(pan, -1, 1, 0);

    // Pick free slot, or steal oldest slot with shortest remaining time.
    let targetSlot = -1;
    let bestProgress = -1;
    for (let i = 0; i < MAX_EVENT_SLOTS; i++) {
      if ((this.#evCode[i] ?? 0) === EVENT_CODE_NONE) {
        targetSlot = i;
        break;
      }
      const dur = this.#evDurationS[i] || 1;
      const prog = (this.#evElapsedS[i] ?? 0) / dur;
      if (prog > bestProgress) {
        bestProgress = prog;
        targetSlot = i;
      }
    }
    if (targetSlot < 0) targetSlot = 0;

    this.#evCode[targetSlot] = code;
    this.#evElapsedS[targetSlot] = 0;
    this.#evIntensity[targetSlot] = safeIntensity;
    this.#evPan[targetSlot] = safePan;
    this.#totalEvents++;

    const baseOffset = targetSlot * PARTIALS_PER_EVENT;
    for (let p = 0; p < PARTIALS_PER_EVENT; p++) {
      this.#evPartialPhase[baseOffset + p] = 0;
    }

    if (code === EVENT_CODE_GATE_JUMP) {
      this.#evDurationS[targetSlot] = 2.8;
      const ivs = this.#palette.intervals;
      const root = this.#palette.rootHz;
      // Pick root, 3rd/4th color tone, 5th, and high 9th/octave for open harmonic shimmer.
      const s0 = ivs[0] ?? 0;
      const s1 = ivs[2] ?? 4;
      const s2 = ivs[4] ?? 7;
      const s3 = ivs[6] ?? 14;
      this.#evPartialFreq[baseOffset] = root * 0.5 * 2 ** (s0 / 12);
      this.#evPartialFreq[baseOffset + 1] = root * 2 ** (s1 / 12);
      this.#evPartialFreq[baseOffset + 2] = root * 2 ** (s2 / 12);
      this.#evPartialFreq[baseOffset + 3] = root * 2 ** (s3 / 12);
    } else if (code === EVENT_CODE_RIM_LAUNCH) {
      this.#evDurationS[targetSlot] = 1.1;
      this.#evPartialFreq[baseOffset] = 96;
      this.#evPartialFreq[baseOffset + 1] = 144;
      this.#evPartialFreq[baseOffset + 2] = 288;
      this.#evPartialFreq[baseOffset + 3] = 432;
    } else if (code === EVENT_CODE_PLASMA_ENTRY) {
      this.#evDurationS[targetSlot] = 1.4;
      this.#evPartialFreq[baseOffset] = 180;
      this.#evPartialFreq[baseOffset + 1] = 360;
      this.#evPartialFreq[baseOffset + 2] = 720;
      this.#evPartialFreq[baseOffset + 3] = 1080;
    } else {
      // dock-seal
      this.#evDurationS[targetSlot] = 0.9;
      const root = this.#palette.rootHz;
      const fifth = this.#palette.intervals[4] ?? 7;
      this.#evPartialFreq[baseOffset] = root;
      this.#evPartialFreq[baseOffset + 1] = root * 2 ** (fifth / 12);
      this.#evPartialFreq[baseOffset + 2] = 84;
      this.#evPartialFreq[baseOffset + 3] = 126;
    }
  }

  /**
   * Renders `frames` stereo samples into `left` (and optional `right`).
   * Strictly zero heap allocations; outputs exact `0` when dormant or unpressurized in vacuum.
   */
  render(
    left: Float32Array,
    right: Float32Array | null,
    frames: number,
    patch?: Readonly<Partial<SystemSpaceAudioParams>>,
  ): void {
    if (!Number.isFinite(frames) || frames <= 0) return;
    const n = Math.min(Math.floor(frames), left.length, right ? right.length : left.length);
    if (n <= 0) return;

    if (patch) mergeSystemSpaceAudioParams(this.#params, patch);
    const p = this.#params;
    const mix = computeSystemSpaceMixTargets(p, this.#mixTargets);

    const masterTarget = p.active ? clampFinite(p.masterGain, 0, 2, 0.75) : 0;
    // Drain stale one-shot triggers once the dormant voice has fully faded to silence.
    if (!p.active && this.#masterSmooth < 1e-6) {
      this.#evCode.fill(EVENT_CODE_NONE);
    }

    // Count active polyphonic event slots before clearing inactive state.
    let activeEvents = 0;
    for (let k = 0; k < MAX_EVENT_SLOTS; k++) {
      if ((this.#evCode[k] ?? 0) !== EVENT_CODE_NONE) activeEvents++;
    }

    const silentNow =
      mix.cabinMix <= 0 &&
      mix.launchMix <= 0 &&
      mix.plasmaMix <= 0 &&
      activeEvents === 0 &&
      this.#cabinMixSmooth < 1e-6 &&
      this.#launchMixSmooth < 1e-6 &&
      this.#plasmaMixSmooth < 1e-6 &&
      this.#masterSmooth < 1e-6;

    if (silentNow) {
      this.#cabinMixSmooth = 0;
      this.#launchMixSmooth = 0;
      this.#plasmaMixSmooth = 0;
      this.#masterSmooth = 0;
      this.#activeVoices = 0;
      this.#cabinAirFilter.reset();
      this.#plasmaShockFilter.reset();
      this.#eventPlasmaFilter.reset();
      this.#plasmaRumbleFilter.reset();
      for (let i = 0; i < n; i++) {
        left[i] = 0;
        if (right) right[i] = 0;
      }
      return;
    }

    const sr = this.#sr;
    const dt = this.#dt;
    const perSampleK = Math.min(1, 1 - Math.exp(-1 / (sr * 0.025)));

    // Precompute panning & plasma filter tuning once per block.
    writeConstantPowerPan(p.dockPan, p.mono, this.#panScratch, 0);
    const dockL = this.#panScratch[0] ?? Math.SQRT1_2;
    const dockR = this.#panScratch[1] ?? Math.SQRT1_2;
    if (activeEvents > 0) {
      for (let k = 0; k < MAX_EVENT_SLOTS; k++) {
        if ((this.#evCode[k] ?? 0) === EVENT_CODE_NONE) continue;
        writeConstantPowerPan(this.#evPan[k] ?? 0, p.mono, this.#eventPanScratch, 0);
        this.#evPanL[k] = this.#eventPanScratch[0] ?? Math.SQRT1_2;
        this.#evPanR[k] = this.#eventPanScratch[1] ?? Math.SQRT1_2;
      }
    }

    if (mix.plasmaMix > 0.001) {
      const shockFc = 620 + mix.plasmaMix * 980;
      this.#plasmaShockFilter.set(shockFc, 2.1, sr);
    }

    const needCabin = mix.cabinMix > 0.001 || this.#cabinMixSmooth > 1e-5;
    const needLaunch = mix.launchMix > 0.001 || this.#launchMixSmooth > 1e-5;
    const needPlasma = mix.plasmaMix > 0.001 || this.#plasmaMixSmooth > 1e-5;

    for (let i = 0; i < n; i++) {
      this.#cabinMixSmooth = flushDenormal(
        this.#cabinMixSmooth + (mix.cabinMix - this.#cabinMixSmooth) * perSampleK,
      );
      this.#launchMixSmooth = flushDenormal(
        this.#launchMixSmooth + (mix.launchMix - this.#launchMixSmooth) * perSampleK,
      );
      this.#plasmaMixSmooth = flushDenormal(
        this.#plasmaMixSmooth + (mix.plasmaMix - this.#plasmaMixSmooth) * perSampleK,
      );
      this.#launchHzSmooth =
        this.#launchHzSmooth + (mix.launchHz - this.#launchHzSmooth) * perSampleK;
      this.#masterSmooth = flushDenormal(
        this.#masterSmooth + (masterTarget - this.#masterSmooth) * perSampleK,
      );

      let outL = 0;
      let outR = 0;

      // 1. Interior cabin pressurization duct airflow & warm hull resonance (0 when depressurized).
      if (needCabin && this.#cabinMixSmooth > 1e-6) {
        const noise = this.#rng.next();
        const duct = this.#cabinAirFilter.stepBand(noise) * 0.11;
        this.#cabinHumPhaseA = (this.#cabinHumPhaseA + 68 * dt) % 1;
        this.#cabinHumPhaseB = (this.#cabinHumPhaseB + 102 * dt) % 1;
        const hum =
          0.075 * Math.sin(TWO_PI * this.#cabinHumPhaseA) +
          0.032 * Math.sin(TWO_PI * this.#cabinHumPhaseB);
        const monoCabin = (duct + hum) * this.#cabinMixSmooth;
        const spread = p.mono
          ? 0
          : 0.015 * Math.cos(TWO_PI * this.#cabinHumPhaseB) * this.#cabinMixSmooth;
        outL += monoCabin + spread;
        outR += monoCabin - spread;
      }

      // 2. Magnetic rim-port launch rail acceleration thrum (rising harmonic pitch & pulse).
      if (needLaunch && this.#launchMixSmooth > 1e-6) {
        const hz = this.#launchHzSmooth;
        const pulseHz = 5.5 + p.launchSpeedFactor * 10.5;
        this.#launchPhaseA = (this.#launchPhaseA + hz * dt) % 1;
        this.#launchPhaseB = (this.#launchPhaseB + hz * 1.503 * dt) % 1;
        this.#launchPulsePhase = (this.#launchPulsePhase + pulseHz * dt) % 1;
        const pulseMod = 0.72 + 0.28 * Math.sin(TWO_PI * this.#launchPulsePhase);
        const carrier =
          0.16 * Math.sin(TWO_PI * this.#launchPhaseA) +
          0.07 * Math.sin(TWO_PI * this.#launchPhaseB) +
          0.03 * Math.sin(TWO_PI * ((this.#launchPhaseA * 3) % 1));
        const sig = carrier * pulseMod * this.#launchMixSmooth;
        outL += sig * dockL;
        outR += sig * dockR;
      }

      // 3. Return-entry atmospheric plasma onset (strictly zero in exterior vacuum).
      if (needPlasma && this.#plasmaMixSmooth > 1e-6) {
        const noise = this.#rng.next();
        const shock = this.#plasmaShockFilter.stepBand(noise) * 0.28;
        const rumble = this.#plasmaRumbleFilter.stepLow(noise) * 0.24;
        const plasmaSig = (shock + rumble) * this.#plasmaMixSmooth;
        outL += plasmaSig * dockL;
        outR += plasmaSig * dockR;
      }

      // 4. Polyphonic Builders' Gate harmonic chord & one-shot transition events.
      if (activeEvents > 0) {
        for (let k = 0; k < MAX_EVENT_SLOTS; k++) {
          const code = this.#evCode[k] ?? 0;
          if (code === EVENT_CODE_NONE) continue;
          const elapsed = (this.#evElapsedS[k] ?? 0) + dt;
          const dur = this.#evDurationS[k] || 1;
          if (elapsed >= dur) {
            this.#evCode[k] = EVENT_CODE_NONE;
            continue;
          }
          this.#evElapsedS[k] = elapsed;
          const u = elapsed / dur;
          const ampScale = this.#evIntensity[k] ?? 0.85;
          const evL = this.#evPanL[k] ?? Math.SQRT1_2;
          const evR = this.#evPanR[k] ?? Math.SQRT1_2;
          const base = k * PARTIALS_PER_EVENT;

          let evSample = 0;
          if (code === EVENT_CODE_GATE_JUMP) {
            const env = Math.min(1, elapsed / 0.08) * Math.exp(-u * 2.8);
            const glide = 1 + 0.018 * u;
            for (let m = 0; m < PARTIALS_PER_EVENT; m++) {
              const f = (this.#evPartialFreq[base + m] ?? 220) * glide;
              const ph = ((this.#evPartialPhase[base + m] ?? 0) + f * dt) % 1;
              this.#evPartialPhase[base + m] = ph;
              evSample += (0.14 / (1 + m * 0.35)) * Math.sin(TWO_PI * ph);
            }
            evSample *= env * ampScale;
          } else if (code === EVENT_CODE_RIM_LAUNCH) {
            const env = Math.min(1, elapsed / 0.012) * Math.exp(-u * 4.2);
            const sweep = 1.25 - 0.55 * u;
            const f0 = (this.#evPartialFreq[base] ?? 96) * sweep;
            const f1 = (this.#evPartialFreq[base + 1] ?? 144) * sweep;
            const ph0 = ((this.#evPartialPhase[base] ?? 0) + f0 * dt) % 1;
            const ph1 = ((this.#evPartialPhase[base + 1] ?? 0) + f1 * dt) % 1;
            this.#evPartialPhase[base] = ph0;
            this.#evPartialPhase[base + 1] = ph1;
            evSample =
              (0.2 * Math.sin(TWO_PI * ph0) + 0.09 * Math.sin(TWO_PI * ph1)) * env * ampScale;
          } else if (code === EVENT_CODE_PLASMA_ENTRY) {
            const env = Math.min(1, elapsed / 0.05) * Math.exp(-u * 3.1);
            const f0 = this.#evPartialFreq[base] ?? 180;
            const ph0 = ((this.#evPartialPhase[base] ?? 0) + f0 * dt) % 1;
            this.#evPartialPhase[base] = ph0;
            const burst = this.#eventPlasmaFilter.stepBand(this.#rng.next()) * 0.32;
            evSample = (burst + 0.08 * Math.sin(TWO_PI * ph0)) * env * ampScale;
          } else {
            // dock-seal: crisp airlock thud + two-note confirmation chime
            const env = Math.min(1, elapsed / 0.01) * Math.exp(-u * 4.5);
            const useSecond = u > 0.32;
            const f = useSecond
              ? (this.#evPartialFreq[base + 1] ?? 330)
              : (this.#evPartialFreq[base] ?? 220);
            const ph = ((this.#evPartialPhase[base] ?? 0) + f * dt) % 1;
            this.#evPartialPhase[base] = ph;
            evSample = 0.16 * Math.sin(TWO_PI * ph) * env * ampScale;
          }

          outL += evSample * evL;
          outR += evSample * evR;
        }
      }

      const gain = this.#masterSmooth;
      if (p.mono || right === null) {
        const monoSample = flushDenormal(
          clampFinite(Math.tanh(0.5 * (outL + outR) * gain), -0.95, 0.95, 0),
        );
        left[i] = monoSample;
        if (right) right[i] = monoSample;
      } else {
        left[i] = flushDenormal(clampFinite(Math.tanh(outL * gain), -0.95, 0.95, 0));
        right[i] = flushDenormal(clampFinite(Math.tanh(outR * gain), -0.95, 0.95, 0));
      }
    }

    // Flush filters each rendered block so denormals never accumulate during decays.
    this.#cabinAirFilter.flush();
    this.#plasmaShockFilter.flush();
    this.#eventPlasmaFilter.flush();
    this.#plasmaRumbleFilter.flush();

    let voiceCount = 0;
    if (this.#cabinMixSmooth > 0.002) voiceCount++;
    if (this.#launchMixSmooth > 0.002) voiceCount++;
    if (this.#plasmaMixSmooth > 0.002) voiceCount++;
    for (let k = 0; k < MAX_EVENT_SLOTS; k++) {
      if ((this.#evCode[k] ?? 0) !== EVENT_CODE_NONE) voiceCount++;
    }
    this.#activeVoices = voiceCount;
  }
}
