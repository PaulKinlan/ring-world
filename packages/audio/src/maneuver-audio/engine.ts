// Pure procedural WebAudio companion engine (`ManeuverAudioEngine`) for:
// 1. Supersonic Mach N-wave double-impulse boom + air-crack burst + transonic cabin rumble,
// 2. Boost Overdrive resonant turbine afterburner + stereo Doppler barrel-roll / slingshot whoosh,
// 3. Proximity-attenuated, Doppler-shifted dual-detuned acoustic-wing flycycle patrol ion-choir.
//
// Guarantees: 0 per-frame allocations in `update()` (all oscillators, looping noise sources,
// filters, gains, and panners are pre-allocated once in constructor), strictly finite-clamped
// AudioParams, deterministic xorshift32 noise buffer (0 `Math.random`), and idempotent `dispose()`
// stopping and disconnecting every node cleanly.
import { computeManeuverAudioParamsInto } from './params.ts';
import {
  createEmptyManeuverAudioParams,
  createManeuverAudioState,
  MANEUVER_MAX_FREQ_HZ,
  MANEUVER_MAX_GAIN,
  MANEUVER_MIN_FREQ_HZ,
  type ManeuverAudioEngineOptions,
  type ManeuverAudioInput,
  type ManeuverAudioParams,
  type ManeuverAudioState,
  type ManeuverAudioStats,
} from './types.ts';

const DEFAULT_SMOOTHING_S = 0.035;
const DEFAULT_NOISE_SEED = 0x517c_c1b7;

function clampSafe(v: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(v)) return fallback;
  if (v <= min) return min;
  if (v >= max) return max;
  return v === 0 ? 0 : v;
}

function nowOf(ctx: BaseAudioContext): number {
  const t = ctx.currentTime;
  return Number.isFinite(t) && t >= 0 ? t : 0;
}

function setParamSmooth(
  param: AudioParam | undefined,
  now: number,
  value: number,
  tauS: number,
): void {
  if (!param || !Number.isFinite(value)) return;
  try {
    if (typeof param.setTargetAtTime === 'function') {
      param.setTargetAtTime(value, now, tauS);
      return;
    }
    param.value = value;
  } catch {
    try {
      param.value = value;
    } catch {
      // Ignore writes to closed contexts.
    }
  }
}

function createDeterministicNoiseBuffer(ctx: BaseAudioContext, seedIn: number): AudioBuffer | null {
  if (typeof ctx.createBuffer !== 'function') return null;
  try {
    const rawSr = ctx.sampleRate;
    const sampleRate =
      Number.isFinite(rawSr) && rawSr >= 8_000 && rawSr <= 192_000 ? rawSr : 48_000;
    const length = Math.max(1_024, Math.min(48_000, Math.round(sampleRate)));
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    let s = seedIn >>> 0 || DEFAULT_NOISE_SEED;
    for (let i = 0; i < data.length; i++) {
      s ^= (s << 13) >>> 0;
      s ^= s >>> 17;
      s ^= (s << 5) >>> 0;
      data[i] = (s >>> 0) * (2 / 4_294_967_296) - 1;
    }
    return buffer;
  } catch {
    return null;
  }
}

function safeStop(node: { stop?: () => void } | null | undefined): void {
  if (!node || typeof node.stop !== 'function') return;
  try {
    node.stop();
  } catch {
    // Ignore already-stopped nodes.
  }
}

function safeDisconnect(node: { disconnect?: () => void } | null | undefined): void {
  if (!node || typeof node.disconnect !== 'function') return;
  try {
    node.disconnect();
  } catch {
    // Ignore already-disconnected nodes.
  }
}

/**
 * Pure procedural WebAudio companion for supersonic flight, boost maneuvers, and flycycle patrols.
 * Pre-allocates the entire audio graph once on construction so `update()` performs 0 heap allocations.
 */
export class ManeuverAudioEngine {
  readonly #ctx: BaseAudioContext;
  readonly #smoothingS: number;
  readonly #baseMasterGain: number;
  readonly #state: ManeuverAudioState = createManeuverAudioState();
  readonly #params: ManeuverAudioParams = createEmptyManeuverAudioParams();

  // Persistent master bus
  readonly #masterGain: GainNode;

  // 1. Mach N-wave sub double-impulse + air-crack + transonic pressure rumble
  readonly #boomSubOsc: OscillatorNode;
  readonly #boomSubFilter: BiquadFilterNode;
  readonly #boomSubGain: GainNode;
  readonly #boomCrackSrc: AudioBufferSourceNode | null;
  readonly #boomCrackFilter: BiquadFilterNode | null;
  readonly #boomCrackGain: GainNode | null;
  readonly #transonicOsc: OscillatorNode;
  readonly #transonicGain: GainNode;

  // 2. Boost Overdrive turbine afterburner + barrel-roll / slingshot stereo Doppler whoosh
  readonly #turbineOscA: OscillatorNode;
  readonly #turbineOscB: OscillatorNode;
  readonly #turbineFilter: BiquadFilterNode;
  readonly #turbineGain: GainNode;
  readonly #whooshSrc: AudioBufferSourceNode | null;
  readonly #whooshFilter: BiquadFilterNode | null;
  readonly #whooshGain: GainNode | null;
  readonly #whooshPanner: StereoPannerNode | null;

  // 3. Flycycle patrol harmonic ion-choir (dual-detuned crystalline hum + Doppler + pan)
  readonly #choirOscA: OscillatorNode;
  readonly #choirOscB: OscillatorNode;
  readonly #choirFilter: BiquadFilterNode;
  readonly #choirGain: GainNode;
  readonly #choirPanner: StereoPannerNode | null;

  #disposed = false;
  #updates = 0;

  constructor(ctx: BaseAudioContext, options: ManeuverAudioEngineOptions = {}) {
    this.#ctx = ctx;
    this.#smoothingS = clampSafe(
      options.smoothingTimeS ?? DEFAULT_SMOOTHING_S,
      0.005,
      0.25,
      DEFAULT_SMOOTHING_S,
    );
    this.#baseMasterGain = clampSafe(options.masterGain ?? 1, 0, MANEUVER_MAX_GAIN, 1);

    const now = nowOf(ctx);
    const dest = options.destination ?? ctx.destination;

    this.#masterGain = ctx.createGain();
    this.#masterGain.gain.value = this.#baseMasterGain;
    if (dest) {
      this.#masterGain.connect(dest);
    }

    const noiseBuffer = createDeterministicNoiseBuffer(
      ctx,
      Number.isFinite(options.seed) ? Math.trunc(options.seed as number) : DEFAULT_NOISE_SEED,
    );

    // --- 1a. Mach N-Wave Double-Impulse Sub ---
    this.#boomSubOsc = ctx.createOscillator();
    this.#boomSubOsc.type = 'triangle';
    this.#boomSubOsc.frequency.value = 52;
    this.#boomSubFilter = ctx.createBiquadFilter();
    this.#boomSubFilter.type = 'lowpass';
    this.#boomSubFilter.frequency.value = 165;
    this.#boomSubFilter.Q.value = 1.2;
    this.#boomSubGain = ctx.createGain();
    this.#boomSubGain.gain.value = 0;
    this.#boomSubOsc.connect(this.#boomSubFilter);
    this.#boomSubFilter.connect(this.#boomSubGain);
    this.#boomSubGain.connect(this.#masterGain);
    this.#boomSubOsc.start(now);

    // --- 1b. Mach Air-Crack Noise Burst (persistent looping source, 0 runtime allocations) ---
    if (noiseBuffer && typeof ctx.createBufferSource === 'function') {
      this.#boomCrackSrc = ctx.createBufferSource();
      this.#boomCrackSrc.buffer = noiseBuffer;
      this.#boomCrackSrc.loop = true;
      this.#boomCrackFilter = ctx.createBiquadFilter();
      this.#boomCrackFilter.type = 'bandpass';
      this.#boomCrackFilter.frequency.value = 1_800;
      this.#boomCrackFilter.Q.value = 1.4;
      this.#boomCrackGain = ctx.createGain();
      this.#boomCrackGain.gain.value = 0;
      this.#boomCrackSrc.connect(this.#boomCrackFilter);
      this.#boomCrackFilter.connect(this.#boomCrackGain);
      this.#boomCrackGain.connect(this.#masterGain);
      this.#boomCrackSrc.start(now);
    } else {
      this.#boomCrackSrc = null;
      this.#boomCrackFilter = null;
      this.#boomCrackGain = null;
    }

    // --- 1c. Transonic Cabin Pressure Rumble ---
    this.#transonicOsc = ctx.createOscillator();
    this.#transonicOsc.type = 'sine';
    this.#transonicOsc.frequency.value = 60;
    this.#transonicGain = ctx.createGain();
    this.#transonicGain.gain.value = 0;
    this.#transonicOsc.connect(this.#transonicGain);
    this.#transonicGain.connect(this.#masterGain);
    this.#transonicOsc.start(now);

    // --- 2a. Boost Overdrive Resonant Turbine Afterburner ---
    this.#turbineOscA = ctx.createOscillator();
    this.#turbineOscA.type = 'sawtooth';
    this.#turbineOscA.frequency.value = 120;
    this.#turbineOscB = ctx.createOscillator();
    this.#turbineOscB.type = 'triangle';
    this.#turbineOscB.frequency.value = 180;
    this.#turbineFilter = ctx.createBiquadFilter();
    this.#turbineFilter.type = 'bandpass';
    this.#turbineFilter.frequency.value = 320;
    this.#turbineFilter.Q.value = 1.6;
    this.#turbineGain = ctx.createGain();
    this.#turbineGain.gain.value = 0;
    this.#turbineOscA.connect(this.#turbineFilter);
    this.#turbineOscB.connect(this.#turbineFilter);
    this.#turbineFilter.connect(this.#turbineGain);
    this.#turbineGain.connect(this.#masterGain);
    this.#turbineOscA.start(now);
    this.#turbineOscB.start(now);

    // --- 2b. Barrel-Roll & Thermal Slingshot Stereo Doppler Whoosh ---
    if (noiseBuffer && typeof ctx.createBufferSource === 'function') {
      this.#whooshSrc = ctx.createBufferSource();
      this.#whooshSrc.buffer = noiseBuffer;
      this.#whooshSrc.loop = true;
      this.#whooshFilter = ctx.createBiquadFilter();
      this.#whooshFilter.type = 'bandpass';
      this.#whooshFilter.frequency.value = 280;
      this.#whooshFilter.Q.value = 2.2;
      this.#whooshGain = ctx.createGain();
      this.#whooshGain.gain.value = 0;
      this.#whooshPanner =
        typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
      this.#whooshSrc.connect(this.#whooshFilter);
      this.#whooshFilter.connect(this.#whooshGain);
      if (this.#whooshPanner) {
        this.#whooshPanner.pan.value = 0;
        this.#whooshGain.connect(this.#whooshPanner);
        this.#whooshPanner.connect(this.#masterGain);
      } else {
        this.#whooshGain.connect(this.#masterGain);
      }
      this.#whooshSrc.start(now);
    } else {
      this.#whooshSrc = null;
      this.#whooshFilter = null;
      this.#whooshGain = null;
      this.#whooshPanner = null;
    }

    // --- 3. Flycycle Patrol Dual-Detuned Crystalline Ion-Choir ---
    this.#choirOscA = ctx.createOscillator();
    this.#choirOscA.type = 'sine';
    this.#choirOscA.frequency.value = this.#params.choirFreqAHz;
    this.#choirOscB = ctx.createOscillator();
    this.#choirOscB.type = 'triangle';
    this.#choirOscB.frequency.value = this.#params.choirFreqBHz;
    this.#choirFilter = ctx.createBiquadFilter();
    this.#choirFilter.type = 'lowpass';
    this.#choirFilter.frequency.value = 1_200;
    this.#choirFilter.Q.value = 2.4;
    this.#choirGain = ctx.createGain();
    this.#choirGain.gain.value = 0;
    this.#choirPanner =
      typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
    this.#choirOscA.connect(this.#choirFilter);
    this.#choirOscB.connect(this.#choirFilter);
    this.#choirFilter.connect(this.#choirGain);
    if (this.#choirPanner) {
      this.#choirPanner.pan.value = 0;
      this.#choirGain.connect(this.#choirPanner);
      this.#choirPanner.connect(this.#masterGain);
    } else {
      this.#choirGain.connect(this.#masterGain);
    }
    this.#choirOscA.start(now);
    this.#choirOscB.start(now);
  }

  get isDisposed(): boolean {
    return this.#disposed;
  }

  /** Resets Mach boom hysteresis and cooldown state cleanly (e.g. after teleport / ring switch). */
  resetHysteresis(): void {
    this.#state.boomArmed = true;
    this.#state.boomCooldownS = 0;
    this.#state.lastMach = 0;
  }

  /**
   * Zero-allocation per-frame parameter update. Computes deterministic targets into pre-allocated
   * scratch, schedules supersonic N-wave double-impulse envelopes on Mach crossings, and smoothly
   * drives all continuous oscillators, filters, gains, and stereo panners.
   */
  update(input: ManeuverAudioInput | null | undefined): Readonly<ManeuverAudioParams> {
    if (this.#disposed) return this.#params;

    const p = computeManeuverAudioParamsInto(input, this.#state, this.#params);
    this.#updates += 1;

    const now = nowOf(this.#ctx);
    const tau = this.#smoothingS;

    // Master bus gain (honors both constructor trim and per-frame pause/mute/gain)
    const effectiveMaster = clampSafe(p.masterGain * this.#baseMasterGain, 0, MANEUVER_MAX_GAIN, 0);
    setParamSmooth(this.#masterGain.gain, now, effectiveMaster, tau);

    // 1. Mach N-Wave double-impulse boom + air crack
    if (p.boomTriggered && p.boomIntensity > 0) {
      this.#scheduleSonicBoom(now, p.boomIntensity, p.boomSubHz, p.boomCrackHz);
    } else if (effectiveMaster === 0) {
      setParamSmooth(this.#boomSubGain.gain, now, 0, tau);
      if (this.#boomCrackGain) setParamSmooth(this.#boomCrackGain.gain, now, 0, tau);
    }

    // 1c. Transonic cabin pressure rumble
    setParamSmooth(this.#transonicOsc.frequency, now, p.transonicFreqHz, tau);
    setParamSmooth(this.#transonicGain.gain, now, p.transonicGain, tau);

    // 2a. Boost Overdrive turbine afterburner
    setParamSmooth(this.#turbineOscA.frequency, now, p.turbineFreqHz, tau);
    setParamSmooth(
      this.#turbineOscB.frequency,
      now,
      clampSafe(p.turbineFreqHz * 1.5, MANEUVER_MIN_FREQ_HZ, MANEUVER_MAX_FREQ_HZ, 180),
      tau,
    );
    setParamSmooth(this.#turbineFilter.frequency, now, p.turbineFilterHz, tau);
    setParamSmooth(this.#turbineFilter.Q, now, p.turbineFilterQ, tau);
    setParamSmooth(this.#turbineGain.gain, now, p.turbineGain, tau);

    // 2b. Barrel-roll & thermal slingshot stereo Doppler whoosh
    if (this.#whooshFilter && this.#whooshGain) {
      setParamSmooth(this.#whooshFilter.frequency, now, p.whooshFilterHz, tau);
      setParamSmooth(this.#whooshGain.gain, now, p.whooshGain, tau);
      if (this.#whooshPanner) {
        setParamSmooth(this.#whooshPanner.pan, now, p.whooshPan, tau);
      }
    }

    // 3. Flycycle patrol harmonic ion-choir
    setParamSmooth(this.#choirOscA.frequency, now, p.choirFreqAHz, tau);
    setParamSmooth(this.#choirOscB.frequency, now, p.choirFreqBHz, tau);
    setParamSmooth(this.#choirFilter.frequency, now, p.choirFilterHz, tau);
    setParamSmooth(this.#choirGain.gain, now, p.choirGain, tau);
    if (this.#choirPanner) {
      setParamSmooth(this.#choirPanner.pan, now, p.choirPan, tau);
    }

    return p;
  }

  /** Returns a read-only diagnostic snapshot of engine state and last computed targets. */
  getStats(): ManeuverAudioStats {
    return {
      disposed: this.#disposed,
      updates: this.#updates,
      boomsTriggered: this.#state.boomCount,
      boomArmed: this.#state.boomArmed,
      lastParams: this.#params,
    };
  }

  /** Idempotently stops all oscillators/sources and disconnects every WebAudio node cleanly. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;

    const now = nowOf(this.#ctx);
    setParamSmooth(this.#masterGain.gain, now, 0, 0.005);

    safeStop(this.#boomSubOsc);
    safeStop(this.#boomCrackSrc);
    safeStop(this.#transonicOsc);
    safeStop(this.#turbineOscA);
    safeStop(this.#turbineOscB);
    safeStop(this.#whooshSrc);
    safeStop(this.#choirOscA);
    safeStop(this.#choirOscB);

    safeDisconnect(this.#boomSubOsc);
    safeDisconnect(this.#boomSubFilter);
    safeDisconnect(this.#boomSubGain);
    safeDisconnect(this.#boomCrackSrc);
    safeDisconnect(this.#boomCrackFilter);
    safeDisconnect(this.#boomCrackGain);
    safeDisconnect(this.#transonicOsc);
    safeDisconnect(this.#transonicGain);
    safeDisconnect(this.#turbineOscA);
    safeDisconnect(this.#turbineOscB);
    safeDisconnect(this.#turbineFilter);
    safeDisconnect(this.#turbineGain);
    safeDisconnect(this.#whooshSrc);
    safeDisconnect(this.#whooshFilter);
    safeDisconnect(this.#whooshGain);
    safeDisconnect(this.#whooshPanner);
    safeDisconnect(this.#choirOscA);
    safeDisconnect(this.#choirOscB);
    safeDisconnect(this.#choirFilter);
    safeDisconnect(this.#choirGain);
    safeDisconnect(this.#choirPanner);
    safeDisconnect(this.#masterGain);
  }

  #scheduleSonicBoom(now: number, intensity: number, subHz: number, crackHz: number): void {
    const safeInt = clampSafe(intensity, 0, 1, 0);
    const subPeak1 = clampSafe(safeInt * 0.72, 0.001, MANEUVER_MAX_GAIN, 0.5);
    const subDip = clampSafe(safeInt * 0.16, 0.001, MANEUVER_MAX_GAIN, 0.1);
    const subPeak2 = clampSafe(safeInt * 0.56, 0.001, MANEUVER_MAX_GAIN, 0.4);
    const hiSubHz = clampSafe(subHz * 1.45, MANEUVER_MIN_FREQ_HZ, MANEUVER_MAX_FREQ_HZ, 72);
    const loSubHz = clampSafe(subHz * 0.75, MANEUVER_MIN_FREQ_HZ, MANEUVER_MAX_FREQ_HZ, 38);

    // Double-impulse N-wave bow + tail shock envelope on pre-allocated sub oscillator.
    try {
      const sg = this.#boomSubGain.gain;
      sg.cancelScheduledValues?.(now);
      if (
        typeof sg.setValueAtTime === 'function' &&
        typeof sg.linearRampToValueAtTime === 'function'
      ) {
        sg.setValueAtTime(0, now);
        sg.linearRampToValueAtTime(subPeak1, now + 0.005);
        sg.linearRampToValueAtTime(subDip, now + 0.055);
        sg.linearRampToValueAtTime(subPeak2, now + 0.095);
        if (typeof sg.exponentialRampToValueAtTime === 'function') {
          sg.exponentialRampToValueAtTime(0.0005, now + 0.48);
        } else {
          sg.linearRampToValueAtTime(0.0005, now + 0.48);
        }
        sg.linearRampToValueAtTime(0, now + 0.5);
      } else {
        sg.value = subPeak1;
      }

      const sf = this.#boomSubOsc.frequency;
      sf.cancelScheduledValues?.(now);
      if (
        typeof sf.setValueAtTime === 'function' &&
        typeof sf.exponentialRampToValueAtTime === 'function'
      ) {
        sf.setValueAtTime(hiSubHz, now);
        sf.exponentialRampToValueAtTime(loSubHz, now + 0.35);
      } else {
        sf.value = loSubHz;
      }
    } catch {
      // Isolate minimal/closed WebAudio param scheduling failures.
    }

    // Sharp atmospheric air-crack noise burst on pre-allocated looping noise source.
    if (this.#boomCrackGain && this.#boomCrackFilter) {
      const crackPeak = clampSafe(safeInt * 0.55, 0.001, MANEUVER_MAX_GAIN, 0.4);
      const safeCrackHz = clampSafe(crackHz, MANEUVER_MIN_FREQ_HZ, MANEUVER_MAX_FREQ_HZ, 1_800);
      try {
        setParamSmooth(this.#boomCrackFilter.frequency, now, safeCrackHz, 0.005);
        const cg = this.#boomCrackGain.gain;
        cg.cancelScheduledValues?.(now);
        if (
          typeof cg.setValueAtTime === 'function' &&
          typeof cg.linearRampToValueAtTime === 'function'
        ) {
          cg.setValueAtTime(0, now);
          cg.linearRampToValueAtTime(crackPeak, now + 0.003);
          if (typeof cg.exponentialRampToValueAtTime === 'function') {
            cg.exponentialRampToValueAtTime(0.0005, now + 0.16);
          } else {
            cg.linearRampToValueAtTime(0.0005, now + 0.16);
          }
          cg.linearRampToValueAtTime(0, now + 0.18);
        } else {
          cg.value = crackPeak;
        }
      } catch {
        // Isolate minimal/closed WebAudio param scheduling failures.
      }
    }
  }
}

/** Convenience factory creating a `ManeuverAudioEngine` bound to `ctx`. */
export function createManeuverAudioEngine(
  ctx: BaseAudioContext,
  options?: ManeuverAudioEngineOptions,
): ManeuverAudioEngine {
  return new ManeuverAudioEngine(ctx, options);
}
