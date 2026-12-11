import { musicProfileFromRing } from '@arcward/audio';
import type { MidiConnection, MidiInputInfo, MidiNote } from '@arcward/input';
import { ringSpecFromName } from '@arcward/ringspec';
import { ECHO_STONES_EVENT, ECHO_STONES_READY_EVENT } from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  attachMidiInstruments,
  MIDI_MARKER_MIN_LIT_MS,
  type MidiInstrumentsController,
} from './boot.ts';
import { noteToStoneTone } from './note-to-tone.ts';
import { MIDI_STYLE_ID } from './style.ts';
import { createStoneSynth, STONE_SYNTH_MAX_VOICES, type StoneSynth } from './tone.ts';

const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
const app = { spec };
const KEYS: MidiInputInfo = { id: 'k1', name: 'Test Keys 49', manufacturer: 'Acme' };

let ctrl: MidiInstrumentsController | undefined;
let root: HTMLElement | undefined;

afterEach(() => {
  ctrl?.stop();
  ctrl = undefined;
  root?.remove();
  root = undefined;
});

/** The echo stones panel's bar and `count` visible stone markers, as packages/ui builds them. */
function mountEchoBar(count = 3): { bar: HTMLElement; markers: HTMLButtonElement[] } {
  root = document.createElement('div');
  root.className = 'aw-ui';
  const bar = document.createElement('div');
  bar.className = 'aw-echo-bar';
  root.append(bar);
  const markers: HTMLButtonElement[] = [];
  for (let i = 0; i < count; i++) {
    const m = document.createElement('button');
    m.className = 'aw-echo-marker';
    root.append(m);
    markers.push(m);
  }
  const hidden = document.createElement('button');
  hidden.className = 'aw-echo-marker';
  hidden.hidden = true;
  root.append(hidden);
  document.body.append(root);
  return { bar, markers };
}

function fakeMidi(inputs: MidiInputInfo[] = [KEYS]) {
  const noteCbs = new Set<(n: MidiNote, i: MidiInputInfo) => void>();
  const inputCbs = new Set<(i: readonly MidiInputInfo[]) => void>();
  let current: readonly MidiInputInfo[] = inputs;
  const connection: MidiConnection = {
    get inputs() {
      return current;
    },
    onNote(cb) {
      noteCbs.add(cb);
      return () => noteCbs.delete(cb);
    },
    onInputsChange(cb) {
      inputCbs.add(cb);
      return () => inputCbs.delete(cb);
    },
    close: vi.fn(() => {
      noteCbs.clear();
      inputCbs.clear();
    }),
  };
  return {
    connection,
    play(note: number, on = true, velocity = 100) {
      const n: MidiNote = {
        note,
        velocity: on ? velocity : 0,
        on,
        channel: 0,
        at: Date.now(), // later than the page clock: the measured delay is then just the output's
      };
      for (const cb of [...noteCbs]) cb(n, KEYS);
    },
    setInputs(next: MidiInputInfo[]) {
      current = next;
      for (const cb of [...inputCbs]) cb(current);
    },
  };
}

function fakeSynth() {
  const synth = {
    active: 0,
    noteOn: vi.fn(),
    noteOff: vi.fn(),
    setTimbre: vi.fn(),
    setVolume: vi.fn(),
    outputLatencyMs: () => 8,
    dispose: vi.fn(),
  } satisfies StoneSynth;
  return synth;
}

describe('attachMidiInstruments', () => {
  it('puts "Connect a keyboard" in the echo stones bar and asks for nothing', () => {
    const { bar } = mountEchoBar();
    const connect = vi.fn();
    const createSynth = vi.fn();
    ctrl = attachMidiInstruments(app, { connect, createSynth, supported: true });
    expect(ctrl.button.parentElement?.parentElement).toBe(bar);
    expect(ctrl.button.textContent).toBe('Connect a keyboard');
    expect(ctrl.state).toBe('idle');
    // Panel updates, time passing and focus do not ask either: only a press does.
    document.dispatchEvent(new CustomEvent(ECHO_STONES_READY_EVENT));
    document.dispatchEvent(new CustomEvent(ECHO_STONES_EVENT, { detail: { active: true } }));
    ctrl.button.focus();
    expect(connect).not.toHaveBeenCalled();
    expect(createSynth).not.toHaveBeenCalled();
  });

  it('asks for MIDI once, on the press', async () => {
    mountEchoBar();
    const midi = fakeMidi();
    const connect = vi.fn(async () => midi.connection);
    const synth = fakeSynth();
    ctrl = attachMidiInstruments(app, { connect, createSynth: () => synth, supported: true });
    ctrl.button.click();
    expect(connect).toHaveBeenCalledTimes(1);
    expect(ctrl.button.disabled).toBe(true);
    await vi.waitFor(() => expect(ctrl?.state).toBe('connected'));
    expect(ctrl.button.textContent).toBe('Keyboard: Test Keys 49');
    expect(ctrl.button.getAttribute('aria-pressed')).toBe('true');
    expect(ctrl.inputs).toEqual([KEYS]);
  });

  it('plays each key as a tone in the ring scale and lights a nearby stone', async () => {
    const { markers } = mountEchoBar(3);
    const midi = fakeMidi();
    const synth = fakeSynth();
    ctrl = attachMidiInstruments(app, {
      connect: async () => midi.connection,
      createSynth: () => synth,
      supported: true,
    });
    await ctrl.press();
    const scale = musicProfileFromRing(spec);

    midi.play(61, true, 90); // C sharp: not every scale has it, so it snaps
    const tone = noteToStoneTone(61, scale);
    expect(synth.noteOn).toHaveBeenLastCalledWith(61, tone.hz, 90);
    const litNow = markers.filter((m) => m.classList.contains('aw-midi-lit'));
    expect(litNow).toEqual([markers[tone.degree % 3]]);
    expect(ctrl.notes).toBe(1);
    expect(ctrl.latencyMs).toBeGreaterThanOrEqual(8);

    midi.play(61, false);
    expect(synth.noteOff).toHaveBeenLastCalledWith(61);
    // Stays lit long enough to see after a short tap, then goes dark.
    expect(litNow[0]?.classList.contains('aw-midi-lit')).toBe(true);
    await new Promise((r) => setTimeout(r, MIDI_MARKER_MIN_LIT_MS + 60));
    expect(markers.some((m) => m.classList.contains('aw-midi-lit'))).toBe(false);
  });

  it('keeps a stone lit while another held key still sounds it', async () => {
    const { markers } = mountEchoBar(1);
    const midi = fakeMidi();
    ctrl = attachMidiInstruments(app, {
      connect: async () => midi.connection,
      createSynth: fakeSynth,
      supported: true,
      now: (() => {
        let t = 0;
        return () => (t += 1000);
      })(),
    });
    await ctrl.press();
    midi.play(60);
    midi.play(67);
    midi.play(60, false);
    expect(markers[0]?.classList.contains('aw-midi-lit')).toBe(true);
    midi.play(67, false);
    expect(markers[0]?.classList.contains('aw-midi-lit')).toBe(false);
  });

  it('takes the timbre of the nearest stone and follows keyboards coming and going', async () => {
    mountEchoBar();
    const midi = fakeMidi([]);
    const synth = fakeSynth();
    ctrl = attachMidiInstruments(app, {
      connect: async () => midi.connection,
      createSynth: () => synth,
      supported: true,
    });
    await ctrl.press();
    expect(ctrl.button.textContent).toBe('Keyboard: waiting');
    expect(ctrl.button.nextElementSibling?.textContent).toMatch(/Plug one in/);
    midi.setInputs([KEYS]);
    expect(ctrl.button.textContent).toBe('Keyboard: Test Keys 49');
    midi.setInputs([KEYS, { ...KEYS, id: 'k2' }]);
    expect(ctrl.button.textContent).toBe('Keyboards: 2');

    document.dispatchEvent(
      new CustomEvent(ECHO_STONES_EVENT, {
        detail: { active: true, nearest: { timbre: 'basalt' } },
      }),
    );
    expect(synth.setTimbre).toHaveBeenLastCalledWith('basalt');
    document.dispatchEvent(
      new CustomEvent(ECHO_STONES_EVENT, {
        detail: { active: true, nearest: { timbre: '__proto__' } },
      }),
    );
    expect(synth.setTimbre).toHaveBeenLastCalledWith('basalt');
  });

  it('disconnects on a second press', async () => {
    const { markers } = mountEchoBar(2);
    const midi = fakeMidi();
    const synth = fakeSynth();
    ctrl = attachMidiInstruments(app, {
      connect: async () => midi.connection,
      createSynth: () => synth,
      supported: true,
    });
    await ctrl.press();
    midi.play(60);
    await ctrl.press();
    expect(ctrl.state).toBe('idle');
    expect(midi.connection.close).toHaveBeenCalledTimes(1);
    expect(synth.dispose).toHaveBeenCalledTimes(1);
    expect(markers.some((m) => m.classList.contains('aw-midi-lit'))).toBe(false);
    expect(ctrl.button.textContent).toBe('Connect a keyboard');
  });

  it('says so when MIDI is refused or missing, and can be pressed again', async () => {
    mountEchoBar();
    const denied = Object.assign(new Error('no'), { name: 'NotAllowedError' });
    const connect = vi.fn(() => Promise.reject(denied));
    const synth = fakeSynth();
    ctrl = attachMidiInstruments(app, { connect, createSynth: () => synth, supported: true });
    await ctrl.press();
    expect(ctrl.state).toBe('blocked');
    expect(ctrl.button.nextElementSibling?.textContent).toMatch(/not allowed/);
    expect(synth.dispose).toHaveBeenCalledTimes(1);
    expect(ctrl.button.disabled).toBe(false);
    await ctrl.press();
    expect(connect).toHaveBeenCalledTimes(2);
    ctrl.stop();

    const never = vi.fn();
    ctrl = attachMidiInstruments(app, { connect: never, createSynth: fakeSynth, supported: false });
    await ctrl.press();
    expect(ctrl.state).toBe('unsupported');
    expect(never).not.toHaveBeenCalled();
    expect(ctrl.button.nextElementSibling?.textContent).toMatch(/no Web MIDI/);
  });

  it('shows the button by itself when there is no echo stones bar, and moves in when one appears', async () => {
    ctrl = attachMidiInstruments(app, { connect: vi.fn(), supported: true, floatAfterMs: 20 });
    expect(ctrl.button.isConnected).toBe(false);
    await vi.waitFor(() => expect(ctrl?.button.isConnected).toBe(true));
    expect(ctrl.button.parentElement?.classList.contains('aw-midi-float')).toBe(true);
    const { bar } = mountEchoBar();
    document.dispatchEvent(new CustomEvent(ECHO_STONES_READY_EVENT));
    expect(ctrl.button.parentElement?.parentElement).toBe(bar);
    expect(ctrl.button.parentElement?.classList.contains('aw-midi-float')).toBe(false);
  });

  it('removes everything on stop, even mid-connect', async () => {
    mountEchoBar();
    let resolve: (c: MidiConnection) => void = () => {};
    const midi = fakeMidi();
    ctrl = attachMidiInstruments(app, {
      connect: () => new Promise<MidiConnection>((r) => (resolve = r)),
      createSynth: fakeSynth,
      supported: true,
    });
    const pending = ctrl.press();
    ctrl.stop();
    resolve(midi.connection);
    await pending;
    expect(midi.connection.close).toHaveBeenCalledTimes(1);
    expect(ctrl.button.isConnected).toBe(false);
    expect(document.getElementById(MIDI_STYLE_ID)).toBeNull();
    ctrl = undefined;
  });
});

describe('createStoneSynth', () => {
  it('sounds, damps and limits voices on a real audio context', async () => {
    const context = new AudioContext();
    const synth = createStoneSynth({ context });
    try {
      synth.setTimbre('brass');
      synth.noteOn(60, 220, 100);
      synth.noteOn(64, 277, 80);
      expect(synth.active).toBe(2);
      synth.noteOn(60, 220, 100); // the same key again replaces its tone
      expect(synth.active).toBe(2);
      synth.noteOff(60);
      expect(synth.active).toBe(1);
      for (let k = 0; k < STONE_SYNTH_MAX_VOICES + 5; k++) synth.noteOn(70 + k, 300 + k, 64);
      expect(synth.active).toBe(STONE_SYNTH_MAX_VOICES);
      synth.noteOn(1, Number.NaN, 64);
      synth.noteOff(999);
      synth.setVolume(Number.NaN);
      expect(synth.outputLatencyMs()).toBeGreaterThanOrEqual(0);
    } finally {
      synth.dispose();
      synth.dispose();
      expect(synth.active).toBe(0);
      await context.close();
    }
  });
});
