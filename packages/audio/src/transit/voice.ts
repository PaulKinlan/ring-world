// Zero-allocation procedural DSP voice for Wave M4-A maglev transit acoustics
// (`packages/audio/src/transit/voice.ts`, #1598).
// Synthesizes speed-proportional maglev traction harmonics, viaduct crosswind,
// pre-allocated tunnel early-reflection echo/lowpass damping, and polyphonic station bells.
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
  emptyTransitAudioParams,
  TRANSIT_VACUUM_AIR_DENSITY,
  type TransitAudioCueKind,
  type TransitAudioParams,
  type TransitStationAudioKind,
} from './types.ts';

const MAX_SLOTS = 8;
const TUNNEL_DELAY_L = 1999; // ~41.6 ms at 48 kHz
const TUNNEL_DELAY_R = 2593; // ~54.0 ms at 48 kHz

const KIND_CODE: Record<TransitAudioCueKind, number> = {
  'departure-chime': 0,
  'arrival-chime': 1,
  'tunnel-entry': 2,
  'rim-express': 3,
  'station-beacon': 4,
};

const STATION_PITCH_SCALE: Record<TransitStationAudioKind, number> = {
  'surface-halt': 1.0,
  'undercroft-vault': 0.84,
  'rim-wall-terminal': 1.18,
};

export class TransitVoice {
  readonly sampleRate: number;
  readonly #rng: XorShift32;
  readonly #windFilter = new TptSvf();
  readonly #humFilter = new TptSvf();
  readonly #panScratch = new Float32Array(2);
  readonly #delayL = new Float32Array(TUNNEL_DELAY_L);
  readonly #delayR = new Float32Array(TUNNEL_DELAY_R);
  #delayIdxL = 0;
  #delayIdxR = 0;

  // Smooth bed state
  #speed = 0;
  #viaduct = 0;
  #tunnel = 0;
  #rim = 0;
  #rideEnv = 0;
  #air: number;
  #pan = 0;

  // Maglev harmonic oscillator phases
  #ph1 = 0;
  #ph2 = 0;
  #ph3 = 0;
  #phRim = 0;

  // Pre-allocated SoA trigger pool
  readonly #slotActive = new Uint8Array(MAX_SLOTS);
  readonly #slotKind = new Uint8Array(MAX_SLOTS);
  readonly #slotAge = new Float32Array(MAX_SLOTS);
  readonly #slotDur = new Float32Array(MAX_SLOTS);
  readonly #slotGain = new Float32Array(MAX_SLOTS);
  readonly #slotPanL = new Float32Array(MAX_SLOTS);
  readonly #slotPanR = new Float32Array(MAX_SLOTS);
  readonly #slotP0 = new Float32Array(MAX_SLOTS);
  readonly #slotP1 = new Float32Array(MAX_SLOTS);
  readonly #slotP2 = new Float32Array(MAX_SLOTS);
  readonly #slotPitch = new Float32Array(MAX_SLOTS);
  #cursor = 0;
  #totalTriggers = 0;

  constructor(
    sampleRate: number,
    seed = 0x71a2_5170,
    initialParams: Readonly<TransitAudioParams> = emptyTransitAudioParams(),
  ) {
    this.sampleRate = safeSampleRate(sampleRate);
    this.#rng = new XorShift32(seed);
    this.#air =
      initialParams.airDensity <= TRANSIT_VACUUM_AIR_DENSITY
        ? 0
        : clampFinite(initialParams.airDensity, 0, 1.5, 1);
    this.#speed = clamp01(initialParams.speedNormalized);
    this.#viaduct = clamp01(initialParams.viaductExposure);
    this.#tunnel = clamp01(initialParams.tunnelMix);
    this.#rim = clamp01(initialParams.rimExpress);
    this.#rideEnv = initialParams.active && initialParams.riding ? 1 : 0;
    this.#pan = clampFinite(initialParams.directionPan, -1, 1, 0);
    this.#windFilter.set(420, 1.1, this.sampleRate);
    this.#humFilter.set(950, 0.85, this.sampleRate);
  }

  get activeTriggers(): number {
    let n = 0;
    for (let i = 0; i < MAX_SLOTS; i++) {
      if (this.#slotActive[i] === 1) n++;
    }
    return n;
  }

  get totalTriggers(): number {
    return this.#totalTriggers;
  }

  trigger(
    kind: TransitAudioCueKind,
    pan = 0,
    gain = 0.85,
    stationKind?: TransitStationAudioKind,
    mono = false,
  ): void {
    if (!Object.hasOwn(KIND_CODE, kind)) return;
    let slot = -1;
    for (let i = 0; i < MAX_SLOTS; i++) {
      if (this.#slotActive[i] === 0) {
        slot = i;
        break;
      }
    }
    if (slot < 0) {
      slot = this.#cursor;
      this.#cursor = (this.#cursor + 1) % MAX_SLOTS;
    }

    writeConstantPowerPan(pan, mono, this.#panScratch, 0);
    const kindId = KIND_CODE[kind];
    let dur = 0.65;
    if (kindId === 0)
      dur = 0.72; // departure-chime
    else if (kindId === 1)
      dur = 0.92; // arrival-chime
    else if (kindId === 2)
      dur = 0.42; // tunnel-entry
    else if (kindId === 3)
      dur = 0.78; // rim-express
    else if (kindId === 4) dur = 0.52; // station-beacon

    this.#slotActive[slot] = 1;
    this.#slotKind[slot] = kindId;
    this.#slotAge[slot] = 0;
    this.#slotDur[slot] = dur;
    this.#slotGain[slot] = clampFinite(gain, 0.05, 1.25, 0.85);
    this.#slotPanL[slot] = this.#panScratch[0] ?? Math.SQRT1_2;
    this.#slotPanR[slot] = this.#panScratch[1] ?? Math.SQRT1_2;
    this.#slotP0[slot] = 0;
    this.#slotP1[slot] = 0;
    this.#slotP2[slot] = 0;
    this.#slotPitch[slot] =
      stationKind !== undefined && Object.hasOwn(STATION_PITCH_SCALE, stationKind)
        ? STATION_PITCH_SCALE[stationKind]
        : 1.0;
    this.#totalTriggers++;
  }

  render(
    left: Float32Array,
    right: Float32Array | null,
    frames: number,
    params: Readonly<TransitAudioParams>,
  ): void {
    const requested = Number.isFinite(frames) ? Math.floor(frames) : 0;
    const count = Math.max(0, Math.min(requested, left.length, right ? right.length : left.length));
    if (count === 0) return;

    const dt = 1 / this.sampleRate;
    const slew = 1 - Math.exp(-dt / 0.018);
    const vacuumSlew = 1 - Math.exp(-dt / 0.004);

    const targetAirRaw = clampFinite(params.airDensity, 0, 1.5, 1);
    const inVacuum = targetAirRaw <= TRANSIT_VACUUM_AIR_DENSITY;
    const targetAir = inVacuum ? 0 : Math.min(targetAirRaw, 1.25);

    const isActive = Boolean(params.active);
    const targetRide = isActive && params.riding ? 1 : 0;
    const targetSpeed = isActive ? clamp01(params.speedNormalized) : 0;
    const targetViaduct = isActive ? clamp01(params.viaductExposure) : 0;
    const targetTunnel = isActive ? clamp01(params.tunnelMix) : 0;
    const targetRim = isActive ? clamp01(params.rimExpress) : 0;
    const targetPan = clampFinite(params.directionPan, -1, 1, 0);
    const mono = Boolean(params.mono);

    const windCutoff = 260 + this.#speed * 1350 + this.#viaduct * 900 - this.#tunnel * 220;
    this.#windFilter.set(Math.max(120, windCutoff), 0.95 + this.#viaduct * 0.45, this.sampleRate);
    const humCutoff = 1150 - this.#tunnel * 680 + this.#rim * 550;
    this.#humFilter.set(Math.max(220, humCutoff), 0.8, this.sampleRate);

    const hasActiveSlots = this.activeTriggers > 0;
    if (inVacuum && this.#air < 1e-5) {
      this.#air = 0;
      if (hasActiveSlots) this.#slotActive.fill(0);
      this.#delayL.fill(0);
      this.#delayR.fill(0);
      this.#windFilter.reset();
      this.#humFilter.reset();
      for (let i = 0; i < count; i++) {
        left[i] = 0;
        if (right) right[i] = 0;
      }
      return;
    }

    for (let i = 0; i < count; i++) {
      this.#air += (targetAir - this.#air) * (inVacuum ? vacuumSlew : slew);
      this.#rideEnv += (targetRide - this.#rideEnv) * slew;
      this.#speed += (targetSpeed - this.#speed) * slew;
      this.#viaduct += (targetViaduct - this.#viaduct) * slew;
      this.#tunnel += (targetTunnel - this.#tunnel) * slew;
      this.#rim += (targetRim - this.#rim) * slew;
      this.#pan += (targetPan - this.#pan) * slew;

      if (inVacuum && this.#air < 1e-5) {
        this.#air = 0;
        this.#slotActive.fill(0);
        this.#delayL.fill(0);
        this.#delayR.fill(0);
        this.#windFilter.reset();
        this.#humFilter.reset();
        for (let k = i; k < count; k++) {
          left[k] = 0;
          if (right) right[k] = 0;
        }
        return;
      }

      // 1. Speed-proportional maglev traction harmonics
      const baseHz = 54 + this.#speed * 158;
      this.#ph1 += TWO_PI * baseHz * dt;
      this.#ph2 += TWO_PI * baseHz * 1.997 * dt;
      this.#ph3 += TWO_PI * baseHz * 3.01 * dt;
      this.#phRim += TWO_PI * (baseHz * 4.5 + 140) * dt;
      if (this.#ph1 >= TWO_PI) this.#ph1 -= TWO_PI;
      if (this.#ph2 >= TWO_PI) this.#ph2 -= TWO_PI;
      if (this.#ph3 >= TWO_PI) this.#ph3 -= TWO_PI;
      if (this.#phRim >= TWO_PI) this.#phRim -= TWO_PI;

      const humRaw =
        (Math.sin(this.#ph1) * 0.55 +
          Math.sin(this.#ph2) * (0.24 + 0.16 * this.#speed) +
          Math.sin(this.#ph3) * (0.1 + 0.12 * this.#speed) +
          Math.sin(this.#phRim) * (0.16 * this.#rim)) *
        this.#rideEnv *
        (0.14 + 0.22 * this.#speed);
      const humFiltered = this.#humFilter.stepLow(humRaw);

      // 2. Viaduct crosswind slipstream
      const windNoise = this.#rng.next();
      const windGain = this.#rideEnv * this.#viaduct * (0.04 + 0.12 * this.#speed);
      const windSample = this.#windFilter.stepBand(windNoise) * windGain;

      // Constant-power bed pan
      writeConstantPowerPan(this.#pan, mono, this.#panScratch, 0);
      const bedPanL = this.#panScratch[0] ?? Math.SQRT1_2;
      const bedPanR = this.#panScratch[1] ?? Math.SQRT1_2;

      const bed = humFiltered + windSample;
      let mixL = bed * bedPanL;
      let mixR = bed * bedPanR;

      // 3. Polyphonic station chimes / cue triggers
      for (let s = 0; s < MAX_SLOTS; s++) {
        if (this.#slotActive[s] === 0) continue;
        const age = (this.#slotAge[s] ?? 0) + dt;
        const dur = this.#slotDur[s] ?? 0.6;
        if (age >= dur) {
          this.#slotActive[s] = 0;
          continue;
        }
        this.#slotAge[s] = age;

        const kindId = this.#slotKind[s] ?? 0;
        const gain = this.#slotGain[s] ?? 0.8;
        const pitchScale = this.#slotPitch[s] ?? 1.0;
        const t = age / dur;
        let sample = 0;

        if (kindId === 0) {
          // departure-chime: ascending fifth C5 -> G5
          const env1 = Math.exp(-age * 7.5);
          const env2 = age > 0.11 ? Math.exp(-(age - 0.11) * 6.5) : 0;
          const p0 = (this.#slotP0[s] ?? 0) + TWO_PI * 523.25 * pitchScale * dt;
          const p1 = (this.#slotP1[s] ?? 0) + TWO_PI * 783.99 * pitchScale * dt;
          this.#slotP0[s] = p0 >= TWO_PI ? p0 - TWO_PI : p0;
          this.#slotP1[s] = p1 >= TWO_PI ? p1 - TWO_PI : p1;
          sample = (Math.sin(p0) * env1 * 0.6 + Math.sin(p1) * env2 * 0.75) * 0.28;
        } else if (kindId === 1) {
          // arrival-chime: resolving G5 -> E5 -> C5 shimmer
          const env1 = Math.exp(-age * 7.5);
          const env2 = age > 0.12 ? Math.exp(-(age - 0.12) * 7.0) : 0;
          const env3 = age > 0.24 ? Math.exp(-(age - 0.24) * 5.2) : 0;
          const p0 = (this.#slotP0[s] ?? 0) + TWO_PI * 783.99 * pitchScale * dt;
          const p1 = (this.#slotP1[s] ?? 0) + TWO_PI * 659.25 * pitchScale * dt;
          const p2 = (this.#slotP2[s] ?? 0) + TWO_PI * 523.25 * pitchScale * dt;
          this.#slotP0[s] = p0 >= TWO_PI ? p0 - TWO_PI : p0;
          this.#slotP1[s] = p1 >= TWO_PI ? p1 - TWO_PI : p1;
          this.#slotP2[s] = p2 >= TWO_PI ? p2 - TWO_PI : p2;
          sample =
            (Math.sin(p0) * env1 * 0.45 + Math.sin(p1) * env2 * 0.55 + Math.sin(p2) * env3 * 0.75) *
            0.26;
        } else if (kindId === 2) {
          // tunnel-entry: compressed air pressure whoosh/thump
          const env = Math.sin(Math.PI * Math.min(1, t)) * Math.exp(-age * 5.5);
          const fSweep = 135 - 65 * t;
          const p0 = (this.#slotP0[s] ?? 0) + TWO_PI * fSweep * dt;
          this.#slotP0[s] = p0 >= TWO_PI ? p0 - TWO_PI : p0;
          sample = (Math.sin(p0) * 0.75 + this.#rng.next() * 0.22) * env * 0.34;
        } else if (kindId === 3) {
          // rim-express: rising crystalline lock-in harmonic sweep
          const env = Math.exp(-age * 4.8) * Math.min(1, age * 45);
          const f0 = 330 + 380 * t;
          const p0 = (this.#slotP0[s] ?? 0) + TWO_PI * f0 * dt;
          const p1 = (this.#slotP1[s] ?? 0) + TWO_PI * (f0 * 1.5) * dt;
          this.#slotP0[s] = p0 >= TWO_PI ? p0 - TWO_PI : p0;
          this.#slotP1[s] = p1 >= TWO_PI ? p1 - TWO_PI : p1;
          sample = (Math.sin(p0) * 0.55 + Math.sin(p1) * 0.45) * env * 0.24;
        } else {
          // station-beacon: subtle proximity pulse
          const env1 = Math.exp(-age * 9.0);
          const env2 = age > 0.14 ? Math.exp(-(age - 0.14) * 8.0) : 0;
          const p0 = (this.#slotP0[s] ?? 0) + TWO_PI * 587.33 * pitchScale * dt;
          const p1 = (this.#slotP1[s] ?? 0) + TWO_PI * 880 * pitchScale * dt;
          this.#slotP0[s] = p0 >= TWO_PI ? p0 - TWO_PI : p0;
          this.#slotP1[s] = p1 >= TWO_PI ? p1 - TWO_PI : p1;
          sample = (Math.sin(p0) * env1 + Math.sin(p1) * env2 * 0.8) * 0.18;
        }

        const weighted = sample * gain;
        mixL += weighted * (this.#slotPanL[s] ?? Math.SQRT1_2);
        mixR += weighted * (this.#slotPanR[s] ?? Math.SQRT1_2);
      }

      // 4. Pre-allocated tunnel echo feedback delay
      const echoFeedback = this.#tunnel * 0.34;
      const dL = this.#delayL[this.#delayIdxL] ?? 0;
      const dR = this.#delayR[this.#delayIdxR] ?? 0;
      const wetL = flushDenormal(mixL + dR * echoFeedback);
      const wetR = flushDenormal(mixR + dL * echoFeedback);
      this.#delayL[this.#delayIdxL] = wetL;
      this.#delayR[this.#delayIdxR] = wetR;
      this.#delayIdxL = (this.#delayIdxL + 1) % TUNNEL_DELAY_L;
      this.#delayIdxR = (this.#delayIdxR + 1) % TUNNEL_DELAY_R;

      const tunnelWet = this.#tunnel * 0.36;
      const outL = flushDenormal((mixL + dL * tunnelWet) * this.#air);
      const outR = flushDenormal((mixR + dR * tunnelWet) * this.#air);

      if (mono || right === null) {
        const collapsed = flushDenormal((outL + outR) * 0.5);
        left[i] = collapsed;
        if (right) right[i] = collapsed;
      } else {
        left[i] = outL;
        right[i] = outR;
      }
    }

    this.#windFilter.flush();
    this.#humFilter.flush();
  }
}
