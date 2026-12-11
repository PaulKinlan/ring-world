// ?flags=midi-instruments (task web-midi-instruments, design 47, idea W7, #5057): a "Connect a
// keyboard" button in the echo stones bar. Pressing it is the only thing that asks Chrome
// for MIDI access. After that every key plays the real polyphonic echo stone formant voice
// in the ring's own scale and pulses the matching 3D stone monolith as its tone sounds.
import {
  createEchoStonePlayer,
  type EchoStonePlayer,
  type EchoStoneStrikeHandle,
  type EchoTimbre,
  isEchoTimbre,
  musicProfileFromRing,
} from '@arcward/audio';
import {
  connectMidi,
  type MidiConnection,
  type MidiInputInfo,
  type MidiNote,
  midiSupported,
} from '@arcward/input';
import { obs } from '@arcward/obs';
import {
  ECHO_STONES_EVENT,
  ECHO_STONES_READY_EVENT,
  type EchoStonesPanelDetail,
} from '@arcward/ui';
import type { App } from '../app.ts';
import {
  subscribeAudioA11yPreferences,
  subscribeAudioMutePreference,
} from '../audio/a11y-bridge.ts';
import { dispatchEchoStonePulse } from '../echo-stones/render-bridge.ts';
import { noteToStoneTone, type StoneScale } from './note-to-tone.ts';
import { acquireMidiStyle } from './style.ts';

/** Latency target from the task file: key to sound under 30 ms. */
export const MIDI_LATENCY_TARGET_MS = 30;
/** How long a 3D stone pulse stays lit after a short tap, so it can be seen. */
export const MIDI_MARKER_MIN_LIT_MS = 180;
/** Wait this long for the echo stones bar before showing the button by itself. */
const FLOAT_AFTER_MS = 2500;

export type MidiInstrumentsState = 'idle' | 'asking' | 'connected' | 'blocked' | 'unsupported';

export interface MidiInstrumentsController {
  readonly state: MidiInstrumentsState;
  readonly inputs: readonly MidiInputInfo[];
  /** Notes played since connecting. */
  readonly notes: number;
  /**
   * Median time, ms, from the key's own time stamp to the tone being scheduled, plus the
   * output delay the browser reports, over the last notes. 0 before any note.
   */
  readonly latencyMs: number;
  readonly button: HTMLButtonElement;
  /** What the button does: connect, or disconnect when connected. */
  press(): Promise<void>;
  stop(): void;
}

export interface AttachMidiInstrumentsOptions {
  doc?: Document;
  /** Default `connectMidi` from `@arcward/input`. */
  connect?: () => Promise<MidiConnection>;
  /** Default: `midiSupported()`. */
  supported?: boolean;
  /** Default: `createEchoStonePlayer` with an interactive-latency `AudioContext`. */
  createPlayer?: (volume: number) => EchoStonePlayer;
  /** How long to wait for the echo stones bar before showing the button alone, ms. */
  floatAfterMs?: number;
  /** Clock on the MIDI time stamp's timeline. Default `performance.now`. */
  now?: () => number;
}

type AppLike = Pick<App, 'spec'> & Partial<Pick<App, 'onRingChange'>>;

const median = (values: readonly number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};

function createDefaultMidiPlayer(volume: number): EchoStonePlayer {
  return createEchoStonePlayer(undefined, {
    volume,
    createContext: () => {
      const Ctor = (
        globalThis as { AudioContext?: new (opts?: AudioContextOptions) => AudioContext }
      ).AudioContext;
      if (typeof Ctor !== 'function') return null;
      const ctx = new Ctor({ latencyHint: 'interactive' });
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        void Promise.resolve(ctx.resume()).catch(() => {});
      }
      return ctx;
    },
  });
}

export function attachMidiInstruments(
  app: AppLike,
  options: AttachMidiInstrumentsOptions = {},
): MidiInstrumentsController {
  const doc = options.doc ?? document;
  const connect = options.connect ?? (() => connectMidi());
  const supported = options.supported ?? midiSupported();
  const now = options.now ?? (() => performance.now());
  const makePlayer = options.createPlayer ?? ((volume) => createDefaultMidiPlayer(volume));

  const releaseStyle = acquireMidiStyle(doc);
  const wrap = doc.createElement('span');
  wrap.className = 'aw-midi';
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'aw-midi-btn';
  button.setAttribute('aria-pressed', 'false');
  const status = doc.createElement('span');
  status.className = 'aw-midi-status';
  status.setAttribute('role', 'status');
  wrap.append(button, status);

  let state: MidiInstrumentsState = 'idle';
  let midi: MidiConnection | undefined;
  let player: EchoStonePlayer | undefined;
  let stopped = false;
  let notes = 0;
  let scale: StoneScale = musicProfileFromRing(app.spec);
  let timbre: EchoTimbre = 'crystal';
  let nearbyStoneIds: string[] = [];
  let effectsGain = 1;
  let monoAudio = false;
  let muted = false;
  const lags: number[] = [];
  /** key -> active AudioWorklet strike handle. */
  const held = new Map<number, EchoStoneStrikeHandle>();
  /** key -> the stone ID it pulsed and when. */
  const lit = new Map<number, { stoneId: string; at: number }>();
  const timers = new Set<ReturnType<typeof setTimeout>>();

  const volume = (): number => (muted ? 0 : effectsGain);
  const a11y = subscribeAudioA11yPreferences((prefs) => {
    effectsGain = prefs.effectsGain;
    monoAudio = prefs.monoAudio;
    player?.setVolume(volume());
    player?.updateSpatial({ mono: monoAudio });
  });
  const initialA11y = a11y.get();
  effectsGain = initialA11y.effectsGain;
  monoAudio = initialA11y.monoAudio;
  const mute = subscribeAudioMutePreference((next) => {
    muted = next;
    player?.setVolume(volume());
  });
  muted = mute.get();

  const render = (message = ''): void => {
    const n = midi?.inputs.length ?? 0;
    button.setAttribute('aria-pressed', String(state === 'connected'));
    button.disabled = state === 'asking';
    button.textContent =
      state === 'connected'
        ? n === 0
          ? 'Keyboard: waiting'
          : n === 1
            ? `Keyboard: ${midi?.inputs[0]?.name ?? 'connected'}`
            : `Keyboards: ${n}`
        : state === 'asking'
          ? 'Connecting…'
          : 'Connect a keyboard';
    button.title =
      state === 'connected'
        ? 'Playing echo stone tones from your MIDI keyboard. Press to disconnect.'
        : 'Play echo stone tones from a MIDI keyboard, in this ring’s scale.';
    status.textContent =
      message ||
      (state === 'connected' && n === 0
        ? 'No MIDI keyboard found yet. Plug one in and it will start working.'
        : '');
  };

  // --- placement: inside the echo stones bar when there is one ----------------------------
  const place = (): boolean => {
    const bar = doc.querySelector('.aw-echo-bar');
    if (!bar) return false;
    wrap.classList.remove('aw-midi-float');
    if (wrap.parentElement !== bar) bar.append(wrap);
    return true;
  };
  const onReady = (): void => {
    if (!stopped) place();
  };
  doc.addEventListener(ECHO_STONES_READY_EVENT, onReady);
  const placedInitially = place();
  let floatTimer: ReturnType<typeof setTimeout> | undefined;
  if (!placedInitially) {
    floatTimer = setTimeout(() => {
      floatTimer = undefined;
      if (stopped || place()) return;
      wrap.classList.add('aw-midi-float');
      doc.body.append(wrap);
    }, options.floatAfterMs ?? FLOAT_AFTER_MS);
  }

  // --- the nearest stone gives the timbre and nearby list for 3D pulses -------------------
  const onPanel = (e: Event): void => {
    const detail = (e as CustomEvent<EchoStonesPanelDetail | undefined>).detail;
    const next = detail?.nearest?.timbre;
    if (isEchoTimbre(next) && next !== timbre) {
      timbre = next;
    }
    if (detail?.active === false) {
      nearbyStoneIds = [];
    } else if (Array.isArray(detail?.stones)) {
      const nextIds: string[] = [];
      for (const stone of detail.stones) {
        if (stone && typeof stone.id === 'string' && stone.id.length > 0) {
          nextIds.push(stone.id);
        }
      }
      nearbyStoneIds = nextIds;
    }
    if (!wrap.isConnected || wrap.classList.contains('aw-midi-float')) place();
  };
  doc.addEventListener(ECHO_STONES_EVENT, onPanel);
  // If `.aw-echo-bar` already existed before MIDI mounted (deferred opt-in flag), ask
  // `attachEchoStones` to replay its active stones & timbre once `onPanel` is subscribed.
  if (placedInitially && typeof CustomEvent === 'function') {
    doc.dispatchEvent(new CustomEvent(ECHO_STONES_READY_EVENT));
  }

  const offRing = app.onRingChange?.((next) => {
    scale = musicProfileFromRing(next.spec);
    nearbyStoneIds = [];
  });

  // --- notes ------------------------------------------------------------------------------
  const unlight = (key: number): void => {
    const entry = lit.get(key);
    if (!entry) return;
    lit.delete(key);
    const wait = MIDI_MARKER_MIN_LIT_MS - (now() - entry.at);
    const off = (): void => {
      // Another held key may still be sounding the same stone.
      for (const other of lit.values()) if (other.stoneId === entry.stoneId) return;
      dispatchEchoStonePulse(doc, { stoneId: entry.stoneId, active: false });
    };
    if (wait <= 0) off();
    else {
      const timer = setTimeout(() => {
        timers.delete(timer);
        off();
      }, wait);
      timers.add(timer);
    }
  };

  const onNote = (note: MidiNote): void => {
    if (stopped || !player) return;
    if (!note.on) {
      const activeHandle = held.get(note.note);
      if (activeHandle) {
        held.delete(note.note);
        activeHandle.release();
      }
      unlight(note.note);
      return;
    }
    const prev = held.get(note.note);
    if (prev) {
      held.delete(note.note);
      prev.release();
    }
    const tone = noteToStoneTone(note.note, scale);
    const velocity = Number.isFinite(note.velocity)
      ? Math.min(1, Math.max(0.05, note.velocity / 127))
      : 0.6;
    const handle = player.strike({ timbre, hz: tone.hz, velocity });
    if (handle.active) {
      held.set(note.note, handle);
    }
    const t = now();
    notes++;
    lags.push(Math.max(0, t - note.at) + player.getOutputLatencyMs());
    if (lags.length > 32) lags.shift();
    if (notes === 16) {
      const ms = median(lags);
      obs.event('midi-instruments.latency', {
        ms: Math.round(ms),
        overTarget: ms > MIDI_LATENCY_TARGET_MS,
      });
    }
    // Nearest stones first: pulse the stone's 3D monolith for its scale degree.
    if (nearbyStoneIds.length > 0) {
      const stoneId = nearbyStoneIds[tone.degree % nearbyStoneIds.length];
      if (stoneId) {
        unlight(note.note);
        const intensity = Math.min(1, Math.max(0.55, velocity));
        dispatchEchoStonePulse(doc, { stoneId, active: true, intensity });
        lit.set(note.note, { stoneId, at: t });
      }
    }
  };

  const disconnect = (): void => {
    midi?.close();
    midi = undefined;
    for (const handle of held.values()) handle.release();
    held.clear();
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    const unlitIds = new Set<string>();
    for (const entry of lit.values()) unlitIds.add(entry.stoneId);
    lit.clear();
    for (const stoneId of unlitIds) {
      dispatchEchoStonePulse(doc, { stoneId, active: false });
    }
    player?.dispose();
    player = undefined;
  };

  const press = async (): Promise<void> => {
    if (stopped || state === 'asking') return;
    if (state === 'connected') {
      disconnect();
      state = 'idle';
      obs.event('midi-instruments.disconnect', { notes });
      render();
      return;
    }
    if (!supported) {
      state = 'unsupported';
      render('This browser has no Web MIDI. Chrome and Edge do.');
      return;
    }
    // In the press itself, before any await: start and pre-warm the worklet during gesture.
    try {
      player = makePlayer(volume());
      player.updateSpatial({ distanceM: 0, pan: 0, airDensity: 1, mono: monoAudio, gain: 1 });
      void player.warmup().catch(() => {});
    } catch (err) {
      obs.error(err, { source: 'midi-instruments', step: 'audio' });
      render('Sound could not start in this browser.');
      return;
    }
    state = 'asking';
    render();
    try {
      const connection = await connect();
      if (stopped) {
        connection.close();
        return;
      }
      midi = connection;
      midi.onNote(onNote);
      midi.onInputsChange(() => {
        if (!stopped) render();
      });
      state = 'connected';
      notes = 0;
      lags.length = 0;
      obs.event('midi-instruments.connect', { inputs: midi.inputs.length });
      render();
    } catch (err) {
      disconnect();
      if (stopped) return;
      const name = err instanceof Error ? err.name : '';
      state = name === 'NotSupportedError' ? 'unsupported' : 'blocked';
      obs.event('midi-instruments.blocked', { reason: name || 'error' });
      render(
        name === 'NotSupportedError'
          ? 'This browser has no Web MIDI. Chrome and Edge do.'
          : name === 'NotAllowedError' || name === 'SecurityError'
            ? 'MIDI was not allowed. Allow it from the icon in the address bar, then press again.'
            : 'Could not reach MIDI on this device. Press to try again.',
      );
    }
  };

  const onClick = (): void => {
    void press();
  };
  button.addEventListener('click', onClick);
  render();

  return {
    get state() {
      return state;
    },
    get inputs() {
      return midi?.inputs ?? [];
    },
    get notes() {
      return notes;
    },
    get latencyMs() {
      return median(lags);
    },
    button,
    press,
    stop() {
      if (stopped) return;
      stopped = true;
      if (floatTimer !== undefined) clearTimeout(floatTimer);
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      disconnect();
      button.removeEventListener('click', onClick);
      doc.removeEventListener(ECHO_STONES_READY_EVENT, onReady);
      doc.removeEventListener(ECHO_STONES_EVENT, onPanel);
      offRing?.();
      a11y.stop();
      mute.stop();
      wrap.remove();
      releaseStyle();
    },
  };
}
