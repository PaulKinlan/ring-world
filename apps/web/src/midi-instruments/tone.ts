// A struck echo stone tone for live playing (task web-midi-instruments, design 47).
// The echo stone voice in `@arcward/audio` plays whole four-note cadences inside a worklet
// and has no way to sound one note on demand, so a keyboard cannot drive it yet (follow-up
// issue in the log). Until it can, this plays the same idea with plain Web Audio nodes: a
// struck tone with one bell-like upper partial, coloured by the two formant bands of the
// stone's timbre (the centre frequencies below are the ones the voice uses). Plain nodes
// also keep the path from key to sound short: no message hop to a worklet.

export type StoneTimbre = 'crystal' | 'brass' | 'basalt' | 'reed';

interface TimbreShape {
  readonly f1Hz: number;
  readonly f2Hz: number;
  /** Second oscillator's wave and its ratio to the note. */
  readonly partial: OscillatorType;
  readonly partialRatio: number;
  readonly partialGain: number;
  /** Decay time constant while the key is held, seconds. */
  readonly ringS: number;
}

/** Formants as in packages/audio/src/echo-stones/voice.ts `TIMBRE_PROFILES`. */
const TIMBRES: Readonly<Record<StoneTimbre, TimbreShape>> = {
  crystal: {
    f1Hz: 620,
    f2Hz: 2450,
    partial: 'sine',
    partialRatio: 2.76,
    partialGain: 0.3,
    ringS: 1.1,
  },
  brass: {
    f1Hz: 480,
    f2Hz: 2050,
    partial: 'triangle',
    partialRatio: 2,
    partialGain: 0.34,
    ringS: 0.9,
  },
  basalt: {
    f1Hz: 360,
    f2Hz: 2150,
    partial: 'sine',
    partialRatio: 2.41,
    partialGain: 0.22,
    ringS: 0.7,
  },
  reed: {
    f1Hz: 540,
    f2Hz: 2300,
    partial: 'triangle',
    partialRatio: 3,
    partialGain: 0.2,
    ringS: 0.8,
  },
};

export const STONE_SYNTH_MAX_VOICES = 16;
/** Master level at full volume: a full chord at top velocity stays clear of clipping. */
export const STONE_SYNTH_LEVEL = 0.22;
const ATTACK_S = 0.004;
const RELEASE_S = 0.07;

export function isStoneTimbre(raw: unknown): raw is StoneTimbre {
  return typeof raw === 'string' && Object.hasOwn(TIMBRES, raw);
}

export interface StoneSynth {
  /** Sounds a tone for `key` (the MIDI note held). `velocity` is 0..127. */
  noteOn(key: number, hz: number, velocity: number): void;
  /** Damps the tone `key` started. */
  noteOff(key: number): void;
  /** Stone timbre for the next notes. */
  setTimbre(timbre: StoneTimbre): void;
  /** Output volume, 0..1 (the player's effects volume; 0 when muted). */
  setVolume(volume: number): void;
  /** What the browser reports for the delay from scheduling a sound to hearing it, ms. */
  outputLatencyMs(): number;
  /** Keys sounding now. */
  readonly active: number;
  dispose(): void;
}

interface Voice {
  readonly key: number;
  readonly gain: GainNode;
  readonly oscs: readonly OscillatorNode[];
}

/**
 * Creates the synth. Call it from a press: it makes (or resumes) an `AudioContext`, which
 * browsers only allow to sound after a gesture.
 */
export function createStoneSynth(
  options: { context?: AudioContext; volume?: number } = {},
): StoneSynth {
  const owns = options.context === undefined;
  const ctx = options.context ?? new AudioContext({ latencyHint: 'interactive' });
  if (ctx.state === 'suspended') void ctx.resume().catch(() => {});

  let timbre: TimbreShape = TIMBRES.crystal;
  let disposed = false;
  const voices: Voice[] = [];

  // voices -> bus -> body (dry) + two formant bands -> master -> out
  const bus = ctx.createGain();
  const body = ctx.createGain();
  body.gain.value = 0.55;
  const f1 = ctx.createBiquadFilter();
  f1.type = 'bandpass';
  f1.Q.value = 2.2;
  const f2 = ctx.createBiquadFilter();
  f2.type = 'bandpass';
  f2.Q.value = 3.5;
  const f1Gain = ctx.createGain();
  f1Gain.gain.value = 0.7;
  const f2Gain = ctx.createGain();
  f2Gain.gain.value = 0.35;
  const master = ctx.createGain();
  const clampVolume = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
  master.gain.value = STONE_SYNTH_LEVEL * clampVolume(options.volume ?? 1);
  bus.connect(body).connect(master);
  bus.connect(f1).connect(f1Gain).connect(master);
  bus.connect(f2).connect(f2Gain).connect(master);
  master.connect(ctx.destination);

  const applyTimbre = (): void => {
    f1.frequency.value = timbre.f1Hz;
    f2.frequency.value = timbre.f2Hz;
  };
  applyTimbre();

  const release = (voice: Voice, fadeS: number): void => {
    const t = ctx.currentTime;
    voice.gain.gain.cancelScheduledValues(t);
    voice.gain.gain.setTargetAtTime(0, t, fadeS / 3);
    for (const osc of voice.oscs) osc.stop(t + fadeS * 2);
  };

  const drop = (voice: Voice): void => {
    const i = voices.indexOf(voice);
    if (i >= 0) voices.splice(i, 1);
  };

  return {
    get active() {
      return voices.length;
    },
    noteOn(key, hz, velocity) {
      if (disposed || !Number.isFinite(hz) || hz <= 0) return;
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
      const held = voices.find((v) => v.key === key);
      if (held) {
        release(held, 0.02);
        drop(held);
      }
      while (voices.length >= STONE_SYNTH_MAX_VOICES) {
        const oldest = voices.shift();
        if (oldest) release(oldest, 0.02);
      }
      const t = ctx.currentTime;
      const vel = Number.isFinite(velocity) ? Math.min(1, Math.max(0.05, velocity / 127)) : 0.6;
      const peak = vel * vel * 0.9 + 0.1 * vel;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(peak, t + ATTACK_S);
      gain.gain.setTargetAtTime(0, t + ATTACK_S, timbre.ringS);

      const fundamental = ctx.createOscillator();
      fundamental.type = 'sine';
      fundamental.frequency.value = hz;
      fundamental.connect(gain);
      const upper = ctx.createOscillator();
      upper.type = timbre.partial;
      upper.frequency.value = Math.min(hz * timbre.partialRatio, ctx.sampleRate * 0.45);
      const upperGain = ctx.createGain();
      // The upper partial dies away sooner than the note: the "strike".
      upperGain.gain.setValueAtTime(timbre.partialGain * (0.5 + vel), t);
      upperGain.gain.setTargetAtTime(timbre.partialGain * 0.15, t, 0.18);
      upper.connect(upperGain).connect(gain);
      gain.connect(bus);

      const voice: Voice = { key, gain, oscs: [fundamental, upper] };
      fundamental.onended = () => {
        gain.disconnect();
        drop(voice);
      };
      fundamental.start(t);
      upper.start(t);
      // A held key does not ring for ever: silent after about seven time constants.
      const end = t + ATTACK_S + timbre.ringS * 7;
      fundamental.stop(end);
      upper.stop(end);
      voices.push(voice);
    },
    noteOff(key) {
      if (disposed) return;
      const voice = voices.find((v) => v.key === key);
      if (!voice) return;
      release(voice, RELEASE_S * 3);
      drop(voice);
    },
    setTimbre(next) {
      if (disposed || !isStoneTimbre(next)) return;
      timbre = TIMBRES[next];
      applyTimbre();
    },
    setVolume(volume) {
      if (disposed) return;
      master.gain.setTargetAtTime(STONE_SYNTH_LEVEL * clampVolume(volume), ctx.currentTime, 0.02);
    },
    outputLatencyMs() {
      const base = Number.isFinite(ctx.baseLatency) ? ctx.baseLatency : 0;
      const out = Number.isFinite(ctx.outputLatency) ? ctx.outputLatency : 0;
      return (base + out) * 1000;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const voice of voices.splice(0)) release(voice, 0.02);
      master.disconnect();
      // Resolve first: a context that is already closed throws synchronously in some builds.
      if (owns) {
        try {
          void Promise.resolve(ctx.close()).catch(() => {});
        } catch {
          // Already closed.
        }
      }
    },
  };
}
