// Zero-allocation procedural DSP engine for `?flags=survival` (`SurvivalVoice`, docs/tasks/audio-survival.md).
// Produces visor respiration, physiological lub-dub heartbeat, enclosed-shelter hearth warmth,
// and pressurized suit cues. Enforces exact 0 external acoustic transmission in vacuum
// (`airDensity <= 0.005`) while retaining bone-conducted internal suit/visor cues when `pressurized`.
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
  SURVIVAL_VACUUM_DENSITY,
  type SurvivalAudioParams,
  type SurvivalCueKind,
} from './types.ts';
import {
  getSurvivalWasmRuntime,
  SURVIVAL_WASM_MAX_CHUNK,
  type SurvivalWasmRuntime,
} from './wasm/index.ts';

const POOL_SIZE = 8;

const CUE_CODE: Record<SurvivalCueKind, number> = {
  'visor-seal': 0,
  pressurize: 1,
  depressurize: 2,
  'shelter-warmth': 3,
  'stamina-recover': 4,
  'hypothermia-chime': 5,
};

interface CueProfile {
  readonly baseFreqHz: number;
  readonly endFreqHz: number;
  readonly harmonicRatio: number;
  readonly harmonicMix: number;
  readonly noiseMix: number;
  readonly decayS: number;
  readonly bodyGain: number;
  readonly internal: boolean;
}

const CUE_PROFILES: readonly CueProfile[] = [
  // 0: visor-seal — pneumatic click + upward clamp chirp
  {
    baseFreqHz: 320,
    endFreqHz: 780,
    harmonicRatio: 1.5,
    harmonicMix: 0.35,
    noiseMix: 0.25,
    decayS: 0.14,
    bodyGain: 0.45,
    internal: true,
  },
  // 1: pressurize — rising regulator fill + reassuring double-tone lock
  {
    baseFreqHz: 260,
    endFreqHz: 520,
    harmonicRatio: 1.5,
    harmonicMix: 0.42,
    noiseMix: 0.48,
    decayS: 0.28,
    bodyGain: 0.48,
    internal: true,
  },
  // 2: depressurize — descending hiss valve release
  {
    baseFreqHz: 540,
    endFreqHz: 180,
    harmonicRatio: 1.25,
    harmonicMix: 0.15,
    noiseMix: 0.72,
    decayS: 0.26,
    bodyGain: 0.42,
    internal: false,
  },
  // 3: shelter-warmth — warm harmonic third swell (external/enclosed acoustic)
  {
    baseFreqHz: 293.66,
    endFreqHz: 369.99,
    harmonicRatio: 1.5,
    harmonicMix: 0.5,
    noiseMix: 0.08,
    decayS: 0.42,
    bodyGain: 0.44,
    internal: false,
  },
  // 4: stamina-recover — steady resolved chord inside visor
  {
    baseFreqHz: 349.23,
    endFreqHz: 440,
    harmonicRatio: 1.5,
    harmonicMix: 0.44,
    noiseMix: 0.12,
    decayS: 0.22,
    bodyGain: 0.4,
    internal: true,
  },
  // 5: hypothermia-chime — crisp crystalline cold alert (WCAG gentle sine chime)
  {
    baseFreqHz: 880,
    endFreqHz: 660,
    harmonicRatio: 1.5,
    harmonicMix: 0.48,
    noiseMix: 0.02,
    decayS: 0.3,
    bodyGain: 0.46,
    internal: true,
  },
];

/** Pre-allocated zero-GC procedural voice safe for Web Audio `AudioWorkletProcessor.process()`. */
export class SurvivalVoice {
  readonly #sr: number;
  readonly #rng: XorShift32;
  readonly #breathBp = new TptSvf();
  readonly #shelterLp = new TptSvf();
  readonly #cueNoiseBp = new TptSvf();
  readonly #panOut = new Float32Array(2);

  // Fixed SoA slot pool (0 allocations inside trigger/render).
  readonly #slotCode = new Uint8Array(POOL_SIZE);
  readonly #slotInternal = new Uint8Array(POOL_SIZE);
  readonly #slotAgeS = new Float32Array(POOL_SIZE);
  readonly #slotDecayS = new Float32Array(POOL_SIZE);
  readonly #slotAmp = new Float32Array(POOL_SIZE);
  readonly #slotPhaseA = new Float64Array(POOL_SIZE);
  readonly #slotPhaseB = new Float64Array(POOL_SIZE);
  readonly #slotLeftGain = new Float32Array(POOL_SIZE);
  readonly #slotRightGain = new Float32Array(POOL_SIZE);

  #smoothedAir = 1;
  #smoothedPressurized = 0;
  #smoothedBreathAmp = 0;
  #smoothedHeartAmp = 0;
  #smoothedShelter = 0;
  #breathPhase = 0;
  #heartPhase = 0;
  #hearthPhaseA = 0;
  #hearthPhaseB = 0;
  #nextStealSlot = 0;
  #totalTriggers = 0;

  constructor(sampleRate: number, seed = 0x517c_c1b7, initialParams?: SurvivalAudioParams) {
    this.#sr = safeSampleRate(sampleRate);
    this.#rng = new XorShift32(seed);
    this.#breathBp.set(620, 1.4, this.#sr);
    this.#shelterLp.set(240, Math.SQRT1_2, this.#sr);
    this.#cueNoiseBp.set(1600, 1.1, this.#sr);
    if (initialParams && typeof initialParams === 'object') {
      this.#smoothedAir =
        clampFinite(initialParams.airDensity, 0, 5, 0) > SURVIVAL_VACUUM_DENSITY ? 1 : 0;
      this.#smoothedPressurized = initialParams.pressurized ? 1 : 0;
      this.#smoothedShelter = clamp01(initialParams.shelterEnclosure);
    }
  }

  get activeTriggers(): number {
    let active = 0;
    for (let i = 0; i < POOL_SIZE; i++) {
      if ((this.#slotAmp[i] ?? 0) > 1e-4) active++;
    }
    return active;
  }

  get totalTriggers(): number {
    return this.#totalTriggers;
  }

  /** Queues a pre-allocated one-shot cue into the voice slot ring. */
  trigger(kind: SurvivalCueKind, pan = 0, gain = 0.85, mono = false): void {
    if (!Object.hasOwn(CUE_CODE, kind)) return;
    const code = CUE_CODE[kind];
    const profile = CUE_PROFILES[code];
    if (!profile) return;

    let slot = -1;
    let lowestAmp = Number.POSITIVE_INFINITY;
    let lowestSlot = this.#nextStealSlot;
    for (let i = 0; i < POOL_SIZE; i++) {
      const idx = (this.#nextStealSlot + i) % POOL_SIZE;
      const amp = this.#slotAmp[idx] ?? 0;
      if (amp <= 1e-4) {
        slot = idx;
        break;
      }
      if (amp < lowestAmp) {
        lowestAmp = amp;
        lowestSlot = idx;
      }
    }
    if (slot < 0) slot = lowestSlot;
    this.#nextStealSlot = (slot + 1) % POOL_SIZE;

    // Internal suit/visor chimes stay centered unless explicitly panned; collapse respects mono.
    const clampedPan = profile.internal
      ? clampFinite(pan, -0.45, 0.45, 0)
      : clampFinite(pan, -1, 1, 0);
    writeConstantPowerPan(clampedPan, mono, this.#panOut, 0);

    this.#slotCode[slot] = code;
    this.#slotInternal[slot] = profile.internal ? 1 : 0;
    this.#slotAgeS[slot] = 0;
    this.#slotDecayS[slot] = profile.decayS;
    this.#slotAmp[slot] = clampFinite(gain, 0.05, 1.25, 0.85) * profile.bodyGain;
    this.#slotPhaseA[slot] = 0;
    this.#slotPhaseB[slot] = 0;
    this.#slotLeftGain[slot] = this.#panOut[0] ?? Math.SQRT1_2;
    this.#slotRightGain[slot] = this.#panOut[1] ?? Math.SQRT1_2;
    this.#totalTriggers++;
  }

  /** Clears stale external cues immediately when entering hard vacuum. */
  drainExternalTriggers(): void {
    for (let i = 0; i < POOL_SIZE; i++) {
      if ((this.#slotInternal[i] ?? 0) === 0) {
        this.#slotAmp[i] = 0;
      }
    }
  }

  /** Renders `frames` samples into stereo `(left, right)` strictly allocation-free. */
  render(
    left: Float32Array,
    right: Float32Array | null,
    frames: number,
    params: Readonly<SurvivalAudioParams>,
  ): void {
    if (
      !(left instanceof Float32Array) ||
      (right !== null && !(right instanceof Float32Array)) ||
      !Number.isFinite(frames) ||
      frames <= 0
    ) {
      return;
    }
    const requested = Math.floor(frames);
    const n = Math.max(0, Math.min(requested, left.length, right ? right.length : left.length));
    if (n <= 0) return;
    if (!params || typeof params !== 'object') {
      left.fill(0, 0, n);
      if (right) right.fill(0, 0, n);
      return;
    }

    const dt = 1 / this.#sr;
    const airDensity = clampFinite(params.airDensity, 0, 5, 0);
    const hasAir = airDensity > SURVIVAL_VACUUM_DENSITY;
    const airScale = hasAir ? clamp01(airDensity / 1.2) : 0;
    const pressurized = Boolean(params.pressurized);
    const exertion = clamp01(params.exertion);
    const warmth = clamp01(params.warmth);
    const oxygen = clamp01(params.oxygen);
    const coldStress = clamp01((0.45 - warmth) * 1.8) * 0.85 + clamp01((0.35 - oxygen) * 2.2) * 0.9;
    const shelter = hasAir || pressurized ? clamp01(params.shelterEnclosure) : 0;

    // Immediate hard vacuum mute of external beds & external cues when unpressurized.
    if (!hasAir) {
      this.#smoothedAir = 0;
      this.drainExternalTriggers();
    }

    // Target continuous gains:
    // - Visor breathing sounds only when suit pressurized and exerting/low oxygen (or soft settle).
    const targetBreathAmp = pressurized ? 0.04 + 0.11 * Math.max(exertion, 1 - oxygen) : 0;
    // - Heartbeat pulse rises gently with high exertion or cold/hypoxia stress (pressurized or severe stress).
    const targetHeartAmp =
      pressurized || coldStress > 0.25 ? clamp01(0.08 + 0.22 * exertion + 0.26 * coldStress) : 0;
    // - Warm shelter hearth drone requires air or pressurized suit + enclosure > 0.
    const targetShelter = hasAir ? shelter * airScale : pressurized ? shelter * 0.45 : 0;

    // Exact 0 short-circuit when silent in vacuum and unpressurized with no internal cue slots ringing.
    let anyActiveSlot = false;
    for (let s = 0; s < POOL_SIZE; s++) {
      if ((this.#slotAmp[s] ?? 0) > 1e-4) {
        if ((this.#slotInternal[s] ?? 0) === 1 || hasAir) {
          anyActiveSlot = true;
          break;
        }
      }
    }
    if (
      !hasAir &&
      !pressurized &&
      this.#smoothedPressurized <= 1e-4 &&
      this.#smoothedBreathAmp <= 1e-4 &&
      this.#smoothedHeartAmp <= 1e-4 &&
      this.#smoothedShelter <= 1e-4 &&
      !anyActiveSlot
    ) {
      this.#smoothedAir = 0;
      this.#smoothedPressurized = 0;
      this.#smoothedBreathAmp = 0;
      this.#smoothedHeartAmp = 0;
      this.#smoothedShelter = 0;
      this.#breathBp.reset();
      this.#shelterLp.reset();
      this.#cueNoiseBp.reset();
      for (let i = 0; i < n; i++) {
        left[i] = 0;
        if (right) right[i] = 0;
      }
      return;
    }

    // Quantum-invariant exponential smoothing (~12 Hz time constant regardless of block size).
    const smoothK = 1 - Math.exp(-n * dt * 12);
    const targetAir = hasAir ? airScale : 0;
    const targetPress = pressurized ? 1 : 0;
    this.#smoothedAir += (targetAir - this.#smoothedAir) * smoothK;
    this.#smoothedPressurized += (targetPress - this.#smoothedPressurized) * smoothK;
    this.#smoothedBreathAmp += (targetBreathAmp - this.#smoothedBreathAmp) * smoothK;
    this.#smoothedHeartAmp += (targetHeartAmp - this.#smoothedHeartAmp) * smoothK;
    this.#smoothedShelter += (targetShelter - this.#smoothedShelter) * smoothK;

    if (!hasAir && !pressurized && this.#smoothedPressurized < 1e-4) {
      this.#smoothedPressurized = 0;
      this.#smoothedBreathAmp = 0;
      this.#smoothedShelter = 0;
    }

    // Respiration & cardiac frequencies scaled gently by physiology.
    const breathHz = 0.22 + 0.45 * exertion + 0.18 * coldStress;
    const heartHz = (58 + 78 * exertion + 28 * coldStress) / 60;
    const hearthHzA = 98 + 18 * warmth;
    const hearthHzB = hearthHzA * 1.498;

    const mono = Boolean(params.mono) || right === null;
    const rt = getSurvivalWasmRuntime();
    if (rt !== null) {
      this.#renderWasm(
        rt,
        left,
        right,
        n,
        dt,
        breathHz,
        heartHz,
        hearthHzA,
        hearthHzB,
        hasAir,
        mono,
        anyActiveSlot,
      );
      return;
    }

    this.#renderTs(left, right, n, dt, breathHz, heartHz, hearthHzA, hearthHzB, hasAir, mono);
  }

  #initCueTable(rt: SurvivalWasmRuntime): void {
    const table = rt.cueTable;
    for (let i = 0; i < CUE_PROFILES.length; i++) {
      const p = CUE_PROFILES[i];
      if (!p) continue;
      const base = i * 5;
      table[base] = p.baseFreqHz;
      table[base + 1] = p.endFreqHz - p.baseFreqHz;
      table[base + 2] = p.harmonicRatio;
      table[base + 3] = p.harmonicMix;
      table[base + 4] = p.noiseMix;
    }
    rt.cueTableReady = true;
  }

  #renderWasm(
    rt: SurvivalWasmRuntime,
    left: Float32Array,
    right: Float32Array | null,
    n: number,
    dt: number,
    breathHz: number,
    heartHz: number,
    hearthHzA: number,
    hearthHzB: number,
    hasAir: boolean,
    mono: boolean,
    anyActiveSlot: boolean,
  ): void {
    if (!rt.cueTableReady) this.#initCueTable(rt);

    rt.rng[0] = this.#rng.rng;
    rt.i32[1] = hasAir ? 1 : 0;
    rt.i32[2] = mono ? 1 : 0;
    rt.i32[3] = anyActiveSlot ? 1 : 0;

    const f = rt.f64;
    f[0] = dt;
    f[1] = this.#breathPhase;
    f[2] = breathHz * dt;
    f[3] = this.#smoothedBreathAmp;
    f[4] = this.#heartPhase;
    f[5] = heartHz * dt;
    f[6] = this.#smoothedHeartAmp;
    f[7] = this.#hearthPhaseA;
    f[8] = this.#hearthPhaseB;
    f[9] = hearthHzA * dt;
    f[10] = hearthHzB * dt;
    f[11] = this.#smoothedShelter;

    f[12] = this.#breathBp.ic1;
    f[13] = this.#breathBp.ic2;
    f[14] = this.#breathBp.a1;
    f[15] = this.#breathBp.a2;
    f[16] = this.#breathBp.a3;

    f[17] = this.#shelterLp.ic1;
    f[18] = this.#shelterLp.ic2;
    f[19] = this.#shelterLp.a1;
    f[20] = this.#shelterLp.a2;
    f[21] = this.#shelterLp.a3;

    f[22] = this.#cueNoiseBp.ic1;
    f[23] = this.#cueNoiseBp.ic2;
    f[24] = this.#cueNoiseBp.a1;
    f[25] = this.#cueNoiseBp.a2;
    f[26] = this.#cueNoiseBp.a3;

    if (anyActiveSlot) {
      rt.slotCode.set(this.#slotCode);
      rt.slotInternal.set(this.#slotInternal);
      rt.slotAgeS.set(this.#slotAgeS);
      rt.slotDecayS.set(this.#slotDecayS);
      rt.slotAmp.set(this.#slotAmp);
      rt.slotLeftGain.set(this.#slotLeftGain);
      rt.slotRightGain.set(this.#slotRightGain);
      rt.slotPhaseA.set(this.#slotPhaseA);
      rt.slotPhaseB.set(this.#slotPhaseB);
    }

    if (n === 128) {
      rt.exports.renderBlock(128);
      left.set(rt.outL128, 0);
      if (right) right.set(rt.outR128, 0);
    } else {
      let offset = 0;
      while (offset < n) {
        const chunk = Math.min(n - offset, SURVIVAL_WASM_MAX_CHUNK);
        rt.exports.renderBlock(chunk);
        const outL = rt.outL;
        const outR = rt.outR;
        for (let k = 0; k < chunk; k++) {
          left[offset + k] = outL[k] ?? 0;
          if (right) right[offset + k] = outR[k] ?? 0;
        }
        offset += chunk;
      }
    }

    this.#rng.rng = rt.rng[0] || 1;
    this.#breathPhase = f[1] ?? 0;
    this.#heartPhase = f[4] ?? 0;
    this.#hearthPhaseA = f[7] ?? 0;
    this.#hearthPhaseB = f[8] ?? 0;

    this.#breathBp.ic1 = f[12] ?? 0;
    this.#breathBp.ic2 = f[13] ?? 0;
    this.#shelterLp.ic1 = f[17] ?? 0;
    this.#shelterLp.ic2 = f[18] ?? 0;
    this.#cueNoiseBp.ic1 = f[22] ?? 0;
    this.#cueNoiseBp.ic2 = f[23] ?? 0;

    if (anyActiveSlot) {
      this.#slotAgeS.set(rt.slotAgeS);
      this.#slotAmp.set(rt.slotAmp);
      this.#slotPhaseA.set(rt.slotPhaseA);
      this.#slotPhaseB.set(rt.slotPhaseB);
    }
  }

  #renderTs(
    left: Float32Array,
    right: Float32Array | null,
    n: number,
    dt: number,
    breathHz: number,
    heartHz: number,
    hearthHzA: number,
    hearthHzB: number,
    hasAir: boolean,
    mono: boolean,
  ): void {
    for (let i = 0; i < n; i++) {
      let l = 0;
      let r = 0;

      // 1. Suit/visor breath cycle (shaped bandpass air noise with soft inhale/exhale envelope).
      const bAmp = this.#smoothedBreathAmp;
      if (bAmp > 1e-4) {
        this.#breathPhase = (this.#breathPhase + breathHz * dt) % 1;
        // 0..0.44 inhale, 0.50..0.92 exhale, soft pause at ends.
        const bp = this.#breathPhase;
        let bEnv = 0;
        if (bp < 0.44) {
          bEnv = Math.sin((bp / 0.44) * Math.PI);
        } else if (bp >= 0.5 && bp < 0.92) {
          bEnv = 0.72 * Math.sin(((bp - 0.5) / 0.42) * Math.PI);
        }
        const breathSample = this.#breathBp.stepBand(this.#rng.next()) * bEnv * bAmp * 0.48;
        l += breathSample;
        r += breathSample;
      }

      // 2. Two-impulse cardiac lub-dub thump (S1 at phase 0.04, S2 at phase 0.26).
      const hAmp = this.#smoothedHeartAmp;
      if (hAmp > 1e-4) {
        this.#heartPhase = (this.#heartPhase + heartHz * dt) % 1;
        const hp = this.#heartPhase;
        let pulse = 0;
        if (hp < 0.12) {
          const d1 = (hp - 0.04) / 0.035;
          pulse = Math.exp(-d1 * d1) * Math.sin((hp / 0.12) * Math.PI * 2.5);
        } else if (hp >= 0.2 && hp < 0.34) {
          const d2 = (hp - 0.25) / 0.028;
          pulse = 0.72 * Math.exp(-d2 * d2) * Math.sin(((hp - 0.2) / 0.14) * Math.PI * 2.5);
        }
        const heartSample = pulse * hAmp * 0.34;
        l += heartSample;
        r += heartSample;
      }

      // 3. Warm enclosed shelter hearth/insulation drone (zeroed on unpressurized vacuum).
      const shAmp = this.#smoothedShelter;
      if (shAmp > 1e-4) {
        this.#hearthPhaseA = (this.#hearthPhaseA + hearthHzA * dt) % 1;
        this.#hearthPhaseB = (this.#hearthPhaseB + hearthHzB * dt) % 1;
        const tone =
          0.58 * Math.sin(this.#hearthPhaseA * TWO_PI) +
          0.28 * Math.sin(this.#hearthPhaseB * TWO_PI);
        const ember = this.#shelterLp.stepLow(this.#rng.next()) * 0.22;
        const hearth = (tone * 0.065 + ember) * shAmp;
        l += hearth;
        r += hearth;
      }

      // 4. Polyphonic cue slots (internal cues remain audible in vacuum; external gated by air).
      for (let s = 0; s < POOL_SIZE; s++) {
        const amp = this.#slotAmp[s] ?? 0;
        if (amp <= 1e-4) continue;
        if ((this.#slotInternal[s] ?? 0) === 0 && !hasAir) {
          this.#slotAmp[s] = 0;
          continue;
        }
        const code = this.#slotCode[s] ?? 0;
        const prof = CUE_PROFILES[code] ?? CUE_PROFILES[0];
        if (!prof) continue;
        const age = this.#slotAgeS[s] ?? 0;
        const decay = this.#slotDecayS[s] ?? 0.2;
        const env = Math.exp((-age / decay) * 3.8);
        if (env < 1e-3 || age > decay * 1.8) {
          this.#slotAmp[s] = 0;
          continue;
        }
        const pitchT = clamp01(age / decay);
        const freq = prof.baseFreqHz + (prof.endFreqHz - prof.baseFreqHz) * pitchT;
        const pA = ((this.#slotPhaseA[s] ?? 0) + freq * dt) % 1;
        const pB = ((this.#slotPhaseB[s] ?? 0) + freq * prof.harmonicRatio * dt) % 1;
        this.#slotPhaseA[s] = pA;
        this.#slotPhaseB[s] = pB;
        this.#slotAgeS[s] = age + dt;

        const body =
          Math.sin(pA * TWO_PI) * (1 - prof.harmonicMix) + Math.sin(pB * TWO_PI) * prof.harmonicMix;
        const hiss =
          prof.noiseMix > 0 ? this.#cueNoiseBp.stepBand(this.#rng.next()) * prof.noiseMix : 0;
        const sample = (body + hiss) * amp * env;
        const lg = mono ? Math.SQRT1_2 : (this.#slotLeftGain[s] ?? Math.SQRT1_2);
        const rg = mono ? Math.SQRT1_2 : (this.#slotRightGain[s] ?? Math.SQRT1_2);
        l += sample * lg;
        r += sample * rg;
      }

      if (mono) {
        const m = flushDenormal(0.5 * (l + r));
        left[i] = m;
        if (right) right[i] = m;
      } else {
        left[i] = flushDenormal(l);
        if (right) right[i] = flushDenormal(r);
      }
    }

    this.#breathBp.flush();
    this.#shelterLp.flush();
    this.#cueNoiseBp.flush();
  }
}
