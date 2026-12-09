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
import {
  createTransitVoiceWasmRuntime,
  isTransitVoiceTsFallbackForced,
  TRANSIT_MAX_WASM_BLOCK,
  type TransitVoiceWasmRuntime,
} from './wasm/index.ts';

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
  readonly #wasm: TransitVoiceWasmRuntime | null;
  readonly #rng: XorShift32;
  readonly #windFilter = new TptSvf();
  readonly #humFilter = new TptSvf();
  readonly #panScratch = new Float32Array(2);
  readonly #delayL: Float32Array;
  readonly #delayR: Float32Array;
  #delayIdxL = 0;
  #delayIdxR = 0;
  #lastRenderWasWasm = false;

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

  // Pre-allocated SoA trigger pool (backed directly by WASM linear memory when available)
  readonly #slotActive: Uint8Array;
  readonly #slotKind: Uint8Array;
  readonly #slotAge: Float32Array;
  readonly #slotDur: Float32Array;
  readonly #slotGain: Float32Array;
  readonly #slotPanL: Float32Array;
  readonly #slotPanR: Float32Array;
  readonly #slotP0: Float32Array;
  readonly #slotP1: Float32Array;
  readonly #slotP2: Float32Array;
  readonly #slotPitch: Float32Array;
  #cursor = 0;
  #totalTriggers = 0;

  constructor(
    sampleRate: number,
    seed = 0x71a2_5170,
    initialParams: Readonly<TransitAudioParams> = emptyTransitAudioParams(),
  ) {
    this.sampleRate = safeSampleRate(sampleRate);
    this.#rng = new XorShift32(seed);
    this.#wasm = createTransitVoiceWasmRuntime();
    if (this.#wasm !== null) {
      const rt = this.#wasm;
      this.#delayL = rt.delayL;
      this.#delayR = rt.delayR;
      this.#slotActive = rt.slotActive;
      this.#slotKind = rt.slotKind;
      this.#slotAge = rt.slotAge;
      this.#slotDur = rt.slotDur;
      this.#slotGain = rt.slotGain;
      this.#slotPanL = rt.slotPanL;
      this.#slotPanR = rt.slotPanR;
      this.#slotP0 = rt.slotP0;
      this.#slotP1 = rt.slotP1;
      this.#slotP2 = rt.slotP2;
      this.#slotPitch = rt.slotPitch;
    } else {
      this.#delayL = new Float32Array(TUNNEL_DELAY_L);
      this.#delayR = new Float32Array(TUNNEL_DELAY_R);
      this.#slotActive = new Uint8Array(MAX_SLOTS);
      this.#slotKind = new Uint8Array(MAX_SLOTS);
      this.#slotAge = new Float32Array(MAX_SLOTS);
      this.#slotDur = new Float32Array(MAX_SLOTS);
      this.#slotGain = new Float32Array(MAX_SLOTS);
      this.#slotPanL = new Float32Array(MAX_SLOTS);
      this.#slotPanR = new Float32Array(MAX_SLOTS);
      this.#slotP0 = new Float32Array(MAX_SLOTS);
      this.#slotP1 = new Float32Array(MAX_SLOTS);
      this.#slotP2 = new Float32Array(MAX_SLOTS);
      this.#slotPitch = new Float32Array(MAX_SLOTS);
    }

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
    if (this.#wasm !== null) {
      this.#syncJsStateToWasm(this.#wasm);
    }
  }

  get activeEngine(): 'wasm' | 'ts' {
    return this.#wasm !== null && !isTransitVoiceTsFallbackForced() ? 'wasm' : 'ts';
  }

  #syncJsStateToWasm(rt: TransitVoiceWasmRuntime): void {
    const f64 = rt.cfgF64;
    f64[10] = this.#air;
    f64[11] = this.#rideEnv;
    f64[12] = this.#speed;
    f64[13] = this.#viaduct;
    f64[14] = this.#tunnel;
    f64[15] = this.#rim;
    f64[16] = this.#pan;
    f64[17] = this.#ph1;
    f64[18] = this.#ph2;
    f64[19] = this.#ph3;
    f64[20] = this.#phRim;
    f64[21] = this.#windFilter.ic1;
    f64[22] = this.#windFilter.ic2;
    f64[26] = this.#humFilter.ic1;
    f64[27] = this.#humFilter.ic2;
    rt.cfgU32[2] = this.#rng.rng;
    rt.cfgI32[3] = this.#delayIdxL;
    rt.cfgI32[4] = this.#delayIdxR;
  }

  #syncWasmStateToJs(rt: TransitVoiceWasmRuntime): void {
    const f64 = rt.cfgF64;
    this.#air = f64[10] ?? this.#air;
    this.#rideEnv = f64[11] ?? this.#rideEnv;
    this.#speed = f64[12] ?? this.#speed;
    this.#viaduct = f64[13] ?? this.#viaduct;
    this.#tunnel = f64[14] ?? this.#tunnel;
    this.#rim = f64[15] ?? this.#rim;
    this.#pan = f64[16] ?? this.#pan;
    this.#ph1 = f64[17] ?? this.#ph1;
    this.#ph2 = f64[18] ?? this.#ph2;
    this.#ph3 = f64[19] ?? this.#ph3;
    this.#phRim = f64[20] ?? this.#phRim;
    this.#windFilter.ic1 = f64[21] ?? 0;
    this.#windFilter.ic2 = f64[22] ?? 0;
    this.#humFilter.ic1 = f64[26] ?? 0;
    this.#humFilter.ic2 = f64[27] ?? 0;
    this.#rng.rng = rt.cfgU32[2] ?? this.#rng.rng;
    this.#delayIdxL = rt.cfgI32[3] ?? 0;
    this.#delayIdxR = rt.cfgI32[4] ?? 0;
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
    if (
      !(left instanceof Float32Array) ||
      (right !== null && !(right instanceof Float32Array)) ||
      !Number.isFinite(frames) ||
      frames <= 0
    ) {
      return;
    }
    const count = Math.max(
      0,
      Math.min(Math.floor(frames), left.length, right ? right.length : left.length),
    );
    if (count === 0) return;
    if (!params || typeof params !== 'object') {
      left.fill(0, 0, count);
      if (right) right.fill(0, 0, count);
      return;
    }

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

    const rt = this.#wasm;
    const useWasm = rt !== null && !isTransitVoiceTsFallbackForced();
    if (useWasm) {
      if (!this.#lastRenderWasWasm) {
        this.#syncJsStateToWasm(rt);
      }
      this.#lastRenderWasWasm = true;
    } else if (this.#lastRenderWasWasm && rt !== null) {
      this.#syncWasmStateToJs(rt);
      this.#lastRenderWasWasm = false;
    }

    const curSpeed = useWasm ? (rt.cfgF64[12] ?? 0) : this.#speed;
    const curViaduct = useWasm ? (rt.cfgF64[13] ?? 0) : this.#viaduct;
    const curTunnel = useWasm ? (rt.cfgF64[14] ?? 0) : this.#tunnel;
    const curRim = useWasm ? (rt.cfgF64[15] ?? 0) : this.#rim;
    const curAir = useWasm ? (rt.cfgF64[10] ?? 0) : this.#air;

    const windCutoff = 260 + curSpeed * 1350 + curViaduct * 900 - curTunnel * 220;
    this.#windFilter.set(Math.max(120, windCutoff), 0.95 + curViaduct * 0.45, this.sampleRate);
    const humCutoff = 1150 - curTunnel * 680 + curRim * 550;
    this.#humFilter.set(Math.max(220, humCutoff), 0.8, this.sampleRate);

    const hasActiveSlots = this.activeTriggers > 0;
    if (inVacuum && curAir < 1e-5) {
      this.#air = 0;
      if (hasActiveSlots) this.#slotActive.fill(0);
      this.#delayL.fill(0);
      this.#delayR.fill(0);
      this.#windFilter.reset();
      this.#humFilter.reset();
      if (rt !== null) {
        rt.cfgF64[10] = 0;
        rt.cfgF64[21] = 0;
        rt.cfgF64[22] = 0;
        rt.cfgF64[26] = 0;
        rt.cfgF64[27] = 0;
      }
      for (let i = 0; i < count; i++) {
        left[i] = 0;
        if (right) right[i] = 0;
      }
      return;
    }

    if (useWasm) {
      const f64 = rt.cfgF64;
      f64[0] = dt;
      f64[1] = slew;
      f64[2] = vacuumSlew;
      f64[3] = targetAir;
      f64[4] = targetRide;
      f64[5] = targetSpeed;
      f64[6] = targetViaduct;
      f64[7] = targetTunnel;
      f64[8] = targetRim;
      f64[9] = targetPan;
      f64[23] = this.#windFilter.a1;
      f64[24] = this.#windFilter.a2;
      f64[25] = this.#windFilter.a3;
      f64[28] = this.#humFilter.a1;
      f64[29] = this.#humFilter.a2;
      f64[30] = this.#humFilter.a3;
      rt.cfgI32[0] = inVacuum ? 1 : 0;
      rt.cfgI32[1] = mono ? 1 : 0;
      rt.cfgI32[5] = mono || right === null ? 1 : 0;

      if (count === 128 && left.length === 128 && (!right || right.length >= 128)) {
        rt.exports.renderBlock(128);
        left.set(rt.outL128);
        if (right) {
          if (right.length === 128) right.set(rt.outR128);
          else {
            const outR = rt.outR;
            for (let i = 0; i < 128; i++) right[i] = outR[i] ?? 0;
          }
        }
        return;
      }

      const outL = rt.outL;
      const outR = rt.outR;
      let offset = 0;
      while (offset < count) {
        const chunk = Math.min(TRANSIT_MAX_WASM_BLOCK, count - offset);
        rt.exports.renderBlock(chunk);
        for (let k = 0; k < chunk; k++) {
          left[offset + k] = outL[k] ?? 0;
          if (right) right[offset + k] = outR[k] ?? 0;
        }
        offset += chunk;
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
