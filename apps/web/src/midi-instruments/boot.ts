// ?flags=midi-instruments (task web-midi-instruments, design 47, idea W7): a "Connect a
// keyboard" button in the echo stones bar. Pressing it is the only thing that asks Chrome
// for MIDI access. After that every key plays a stone tone in the ring's own scale, and the
// markers of the stones nearby light as their tones sound.
import { musicProfileFromRing } from '@arcward/audio';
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
import { noteToStoneTone, type StoneScale } from './note-to-tone.ts';
import { acquireMidiStyle } from './style.ts';
import { createStoneSynth, isStoneTimbre, type StoneSynth, type StoneTimbre } from './tone.ts';

/** Latency target from the task file: key to sound under 30 ms. */
export const MIDI_LATENCY_TARGET_MS = 30;
/** How long a marker stays lit after a short tap, so it can be seen. */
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
  /** Default: `createStoneSynth` (Web Audio). */
  createSynth?: (volume: number) => StoneSynth;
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

export function attachMidiInstruments(
  app: AppLike,
  options: AttachMidiInstrumentsOptions = {},
): MidiInstrumentsController {
  const doc = options.doc ?? document;
  const connect = options.connect ?? (() => connectMidi());
  const supported = options.supported ?? midiSupported();
  const now = options.now ?? (() => performance.now());
  const makeSynth = options.createSynth ?? ((volume) => createStoneSynth({ volume }));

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
  let synth: StoneSynth | undefined;
  let stopped = false;
  let notes = 0;
  let scale: StoneScale = musicProfileFromRing(app.spec);
  let timbre: StoneTimbre = 'crystal';
  let effectsGain = 1;
  let muted = false;
  const lags: number[] = [];
  /** key -> the marker it lit and when. */
  const lit = new Map<number, { el: Element; at: number }>();
  const timers = new Set<ReturnType<typeof setTimeout>>();

  const volume = (): number => (muted ? 0 : effectsGain);
  const a11y = subscribeAudioA11yPreferences((prefs) => {
    effectsGain = prefs.effectsGain;
    synth?.setVolume(volume());
  });
  effectsGain = a11y.get().effectsGain;
  const mute = subscribeAudioMutePreference((next) => {
    muted = next;
    synth?.setVolume(volume());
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
  let floatTimer: ReturnType<typeof setTimeout> | undefined;
  if (!place()) {
    floatTimer = setTimeout(() => {
      floatTimer = undefined;
      if (stopped || place()) return;
      wrap.classList.add('aw-midi-float');
      doc.body.append(wrap);
    }, options.floatAfterMs ?? FLOAT_AFTER_MS);
  }

  // --- the nearest stone gives the timbre; the panel re-renders may drop our node ---------
  const onPanel = (e: Event): void => {
    const detail = (e as CustomEvent<EchoStonesPanelDetail>).detail;
    const next = detail?.nearest?.timbre;
    if (isStoneTimbre(next) && next !== timbre) {
      timbre = next;
      synth?.setTimbre(timbre);
    }
    if (!wrap.isConnected || wrap.classList.contains('aw-midi-float')) place();
  };
  doc.addEventListener(ECHO_STONES_EVENT, onPanel);

  const offRing = app.onRingChange?.((next) => {
    scale = musicProfileFromRing(next.spec);
  });

  // --- notes ------------------------------------------------------------------------------
  const unlight = (key: number): void => {
    const entry = lit.get(key);
    if (!entry) return;
    lit.delete(key);
    const wait = MIDI_MARKER_MIN_LIT_MS - (now() - entry.at);
    const off = (): void => {
      // Another held key may be lighting the same stone.
      for (const other of lit.values()) if (other.el === entry.el) return;
      entry.el.classList.remove('aw-midi-lit');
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
    if (stopped || !synth) return;
    if (!note.on) {
      synth.noteOff(note.note);
      unlight(note.note);
      return;
    }
    const tone = noteToStoneTone(note.note, scale);
    synth.noteOn(note.note, tone.hz, note.velocity);
    const t = now();
    notes++;
    lags.push(Math.max(0, t - note.at) + synth.outputLatencyMs());
    if (lags.length > 32) lags.shift();
    if (notes === 16) {
      const ms = median(lags);
      obs.event('midi-instruments.latency', {
        ms: Math.round(ms),
        overTarget: ms > MIDI_LATENCY_TARGET_MS,
      });
    }
    // Nearest stones first in the panel's marker order: each scale tone has its stone.
    const markers = doc.querySelectorAll('.aw-echo-marker:not([hidden])');
    if (markers.length > 0) {
      const el = markers[tone.degree % markers.length] as Element;
      unlight(note.note);
      el.classList.add('aw-midi-lit');
      lit.set(note.note, { el, at: t });
    }
  };

  const disconnect = (): void => {
    midi?.close();
    midi = undefined;
    synth?.dispose();
    synth = undefined;
    for (const entry of lit.values()) entry.el.classList.remove('aw-midi-lit');
    lit.clear();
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
    // In the press itself, before any await: the audio context needs the gesture.
    try {
      synth = makeSynth(volume());
      synth.setTimbre(timbre);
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
      synth?.dispose();
      synth = undefined;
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
