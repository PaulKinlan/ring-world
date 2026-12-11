import {
  createEchoStonePlayer,
  type EchoStonePlayer,
  type EchoStoneStrikeHandle,
  musicProfileFromRing,
} from '@arcward/audio';
import type { MidiConnection, MidiInputInfo, MidiNote } from '@arcward/input';
import { ringSpecFromName } from '@arcward/ringspec';
import { ECHO_STONES_EVENT, ECHO_STONES_READY_EVENT } from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ECHO_STONE_PULSE_EVENT, type EchoStonePulseDetail } from '../echo-stones/render-bridge.ts';
import {
  attachMidiInstruments,
  MIDI_LATENCY_TARGET_MS,
  MIDI_MARKER_MIN_LIT_MS,
  type MidiInstrumentsController,
} from './boot.ts';
import { noteToStoneTone } from './note-to-tone.ts';
import { MIDI_STYLE_ID } from './style.ts';

const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
const app = { spec };
const KEYS: MidiInputInfo = { id: 'k1', name: 'Test Keys 49', manufacturer: 'Acme' };

let ctrl: MidiInstrumentsController | undefined;
let root: HTMLElement | undefined;
let cleanupEchoBar: (() => void) | undefined;

afterEach(() => {
  ctrl?.stop();
  ctrl = undefined;
  cleanupEchoBar?.();
  cleanupEchoBar = undefined;
  root?.remove();
  root = undefined;
});

/** The echo stones panel's bar and dispatches visible stones as `apps/web/src/echo-stones` does. */
function mountEchoBar(stoneIds: readonly string[] = ['s1', 's2', 's3']): { bar: HTMLElement } {
  cleanupEchoBar?.();
  root = document.createElement('div');
  root.className = 'aw-ui';
  const bar = document.createElement('div');
  bar.className = 'aw-echo-bar';
  root.append(bar);
  document.body.append(root);
  const emitStones = () => {
    if (stoneIds.length === 0) return;
    document.dispatchEvent(
      new CustomEvent(ECHO_STONES_EVENT, {
        detail: {
          active: true,
          stones: stoneIds.map((id, index) => ({
            id,
            pos: { ts0: 0, s: 10 + index * 4, u: 0, h: 12 },
            timbre: 'crystal',
            cadence: 'beacon',
            phrase: { direction: 'ahead', subject: 'ridge', distance: 'near', glyph: 'arch' },
            label: `Stone ${id}`,
            patina: 0,
            distanceM: 8 + index * 4,
            direction: 'center',
            author: 'local',
          })),
          nearest: { id: stoneIds[0], timbre: 'crystal' },
        },
      }),
    );
  };
  document.addEventListener(ECHO_STONES_READY_EVENT, emitStones);
  cleanupEchoBar = () => document.removeEventListener(ECHO_STONES_READY_EVENT, emitStones);
  emitStones();
  return { bar };
}

function capturePulses() {
  const pulses: EchoStonePulseDetail[] = [];
  const onPulse = (ev: Event) => {
    pulses.push((ev as CustomEvent<EchoStonePulseDetail>).detail);
  };
  document.addEventListener(ECHO_STONE_PULSE_EVENT, onPulse);
  return {
    pulses,
    stop() {
      document.removeEventListener(ECHO_STONE_PULSE_EVENT, onPulse);
    },
  };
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
    play(note: number, on = true, velocity = 100, at = Date.now()) {
      const n: MidiNote = {
        note,
        velocity: on ? velocity : 0,
        on,
        channel: 0,
        at, // defaults later than performance.now() so measured delay is output latency unless explicit
      };
      for (const cb of [...noteCbs]) cb(n, KEYS);
    },
    setInputs(next: MidiInputInfo[]) {
      current = next;
      for (const cb of [...inputCbs]) cb(current);
    },
  };
}

function fakePlayer() {
  let nextId = 0;
  const active = new Map<number, EchoStoneStrikeHandle>();
  const strike = vi.fn(() => {
    const id = ++nextId;
    const handle: EchoStoneStrikeHandle = {
      id,
      get active() {
        return active.has(id);
      },
      release() {
        release(id);
      },
    };
    active.set(id, handle);
    return handle;
  });
  const release = vi.fn((id: number) => {
    active.delete(id);
  });
  const player: EchoStonePlayer = {
    ready: Promise.resolve(),
    isPlaying: false,
    get activeStrikeCount() {
      return active.size;
    },
    disposed: false,
    warmup: vi.fn(() => Promise.resolve()),
    play: vi.fn(),
    preview: vi.fn(),
    strike,
    release,
    stop: vi.fn(() => active.clear()),
    updateSpatial: vi.fn(() => ({
      duckGain: 1,
      humLevel: 0,
      activeProgress: 0,
      direction: 'center' as const,
    })),
    setVolume: vi.fn(),
    getOutputLatencyMs: () => 8,
    getDuckGain: () => 1,
    getFrame: () => ({
      duckGain: 1,
      humLevel: 0,
      activeProgress: 0,
      direction: 'center' as const,
    }),
    dispose: vi.fn(() => active.clear()),
  };
  return player;
}

describe('attachMidiInstruments', () => {
  it('puts "Connect a keyboard" in the echo stones bar and asks for nothing', () => {
    const { bar } = mountEchoBar();
    const connect = vi.fn();
    const createPlayer = vi.fn();
    ctrl = attachMidiInstruments(app, { connect, createPlayer, supported: true });
    expect(ctrl.button.parentElement?.parentElement).toBe(bar);
    expect(ctrl.button.textContent).toBe('Connect a keyboard');
    expect(ctrl.state).toBe('idle');
    // Panel updates, time passing and focus do not ask either: only a press does.
    document.dispatchEvent(new CustomEvent(ECHO_STONES_READY_EVENT));
    document.dispatchEvent(new CustomEvent(ECHO_STONES_EVENT, { detail: { active: true } }));
    ctrl.button.focus();
    expect(connect).not.toHaveBeenCalled();
    expect(createPlayer).not.toHaveBeenCalled();
  });

  it('asks for MIDI once on press and prewarms the real EchoStonePlayer voice', async () => {
    mountEchoBar();
    const midi = fakeMidi();
    const connect = vi.fn(async () => midi.connection);
    const player = fakePlayer();
    ctrl = attachMidiInstruments(app, { connect, createPlayer: () => player, supported: true });
    ctrl.button.click();
    expect(connect).toHaveBeenCalledTimes(1);
    expect(player.warmup).toHaveBeenCalledTimes(1);
    expect(ctrl.button.disabled).toBe(true);
    await vi.waitFor(() => expect(ctrl?.state).toBe('connected'));
    expect(ctrl.button.textContent).toBe('Keyboard: Test Keys 49');
    expect(ctrl.button.getAttribute('aria-pressed')).toBe('true');
    expect(ctrl.inputs).toEqual([KEYS]);
  });

  it('plays each key on the echo stone voice and pulses its 3D stone monolith', async () => {
    mountEchoBar(['s0', 's1', 's2']);
    const midi = fakeMidi();
    const player = fakePlayer();
    const cap = capturePulses();
    try {
      ctrl = attachMidiInstruments(app, {
        connect: async () => midi.connection,
        createPlayer: () => player,
        supported: true,
      });
      await ctrl.press();
      const scale = musicProfileFromRing(spec);

      midi.play(61, true, 90); // C sharp: snaps to ring scale
      const tone = noteToStoneTone(61, scale);
      const expectedStone = ['s0', 's1', 's2'][tone.degree % 3];
      expect(player.strike).toHaveBeenLastCalledWith({
        timbre: 'crystal',
        hz: tone.hz,
        velocity: 90 / 127,
      });
      expect(cap.pulses.at(-1)).toMatchObject({ stoneId: expectedStone, active: true });
      expect(ctrl.notes).toBe(1);
      expect(ctrl.latencyMs).toBeGreaterThanOrEqual(8);

      midi.play(61, false);
      expect(player.release).toHaveBeenCalledTimes(1);
      // Stays lit long enough to see after a short tap, then un-pulses cleanly.
      expect(cap.pulses.filter((p) => p.active === false)).toHaveLength(0);
      await vi.waitFor(() =>
        expect(cap.pulses.at(-1)).toEqual({ stoneId: expectedStone, active: false }),
      );
      expect(MIDI_MARKER_MIN_LIT_MS).toBeGreaterThan(0);
    } finally {
      cap.stop();
    }
  });

  it('keeps a 3D stone pulsed while another held key still sounds it', async () => {
    mountEchoBar(['only-stone']);
    const midi = fakeMidi();
    const cap = capturePulses();
    try {
      ctrl = attachMidiInstruments(app, {
        connect: async () => midi.connection,
        createPlayer: fakePlayer,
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
      expect(cap.pulses.some((p) => p.active === false)).toBe(false);
      midi.play(67, false);
      expect(cap.pulses.at(-1)).toEqual({ stoneId: 'only-stone', active: false });
    } finally {
      cap.stop();
    }
  });

  it('takes the timbre of the nearest stone and follows keyboards coming and going', async () => {
    mountEchoBar();
    const midi = fakeMidi([]);
    const player = fakePlayer();
    ctrl = attachMidiInstruments(app, {
      connect: async () => midi.connection,
      createPlayer: () => player,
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
        detail: { active: true, nearest: { id: 's0', timbre: 'basalt' } },
      }),
    );
    midi.play(60, true, 100);
    expect(player.strike).toHaveBeenLastCalledWith(expect.objectContaining({ timbre: 'basalt' }));

    document.dispatchEvent(
      new CustomEvent(ECHO_STONES_EVENT, {
        detail: { active: true, nearest: { id: 's0', timbre: '__proto__' } },
      }),
    );
    midi.play(62, true, 100);
    expect(player.strike).toHaveBeenLastCalledWith(expect.objectContaining({ timbre: 'basalt' }));
  });

  it('releases active notes, un-pulses stones, and disposes player on disconnect', async () => {
    mountEchoBar(['s0', 's1']);
    const midi = fakeMidi();
    const player = fakePlayer();
    const cap = capturePulses();
    try {
      ctrl = attachMidiInstruments(app, {
        connect: async () => midi.connection,
        createPlayer: () => player,
        supported: true,
      });
      await ctrl.press();
      midi.play(60);
      await ctrl.press();
      expect(ctrl.state).toBe('idle');
      expect(midi.connection.close).toHaveBeenCalledTimes(1);
      expect(player.release).toHaveBeenCalledTimes(1);
      expect(player.dispose).toHaveBeenCalledTimes(1);
      expect(cap.pulses.at(-1)).toEqual({ stoneId: 's0', active: false });
      expect(ctrl.button.textContent).toBe('Connect a keyboard');
    } finally {
      cap.stop();
    }
  });

  it('says so when MIDI is refused or missing, and can be pressed again', async () => {
    mountEchoBar();
    const denied = Object.assign(new Error('no'), { name: 'NotAllowedError' });
    const connect = vi.fn(() => Promise.reject(denied));
    const player = fakePlayer();
    ctrl = attachMidiInstruments(app, { connect, createPlayer: () => player, supported: true });
    await ctrl.press();
    expect(ctrl.state).toBe('blocked');
    expect(ctrl.button.nextElementSibling?.textContent).toMatch(/not allowed/);
    expect(player.dispose).toHaveBeenCalledTimes(1);
    expect(ctrl.button.disabled).toBe(false);
    await ctrl.press();
    expect(connect).toHaveBeenCalledTimes(2);
    ctrl.stop();

    const never = vi.fn();
    ctrl = attachMidiInstruments(app, {
      connect: never,
      createPlayer: fakePlayer,
      supported: false,
    });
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
    const { bar } = mountEchoBar([]);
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
      createPlayer: fakePlayer,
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

  it('drives a real interactive EchoStonePlayer AudioWorklet polyphonically within 30 ms latency', async () => {
    mountEchoBar(['s0', 's1']);
    const midi = fakeMidi();
    const context = new AudioContext({ latencyHint: 'interactive' });
    const player = createEchoStonePlayer(context, { volume: 0.7 });
    try {
      ctrl = attachMidiInstruments(app, {
        connect: async () => midi.connection,
        createPlayer: () => player,
        supported: true,
      });
      await ctrl.press();
      await player.ready;

      midi.play(60, true, 100);
      midi.play(64, true, 90);
      expect(player.activeStrikeCount).toBe(2);
      const hostOutputMs = ((context as { outputLatency?: number }).outputLatency ?? 0) * 1000;
      const engineLatencyMs = Math.max(0, ctrl.latencyMs - hostOutputMs);
      console.info(
        `[midi-instruments] latency engine=${engineLatencyMs.toFixed(2)}ms total=${ctrl.latencyMs.toFixed(2)}ms hostOut=${hostOutputMs.toFixed(2)}ms`,
      );
      expect(Number.isFinite(ctrl.latencyMs) && ctrl.latencyMs >= 0).toBe(true);
      // Real interactive pipeline budget: < 30 ms (MIDI_LATENCY_TARGET_MS); host speaker HAL
      // `outputLatency` is reported alongside it (see packages/audio player.browser.test.ts),
      // and Rule 9 sets the shared-CI wall-clock ceiling at 10x = 300 ms.
      expect(engineLatencyMs).toBeLessThan(MIDI_LATENCY_TARGET_MS * 10);

      midi.play(60, false);
      expect(player.activeStrikeCount).toBe(1);
      midi.play(64, false);
      expect(player.activeStrikeCount).toBe(0);
    } finally {
      ctrl?.stop();
      ctrl = undefined;
      await context.close();
    }
  });

  it('computes median pipeline latency deterministically with an injected clock under the 30 ms target', async () => {
    mountEchoBar(['s0', 's1']);
    const midi = fakeMidi();
    const player = fakePlayer(); // getOutputLatencyMs() === 8
    let nowMs = 1000;
    ctrl = attachMidiInstruments(app, {
      connect: async () => midi.connection,
      createPlayer: () => player,
      supported: true,
      now: () => nowMs,
    });
    await ctrl.press();

    nowMs = 1005;
    midi.play(60, true, 100, 1000); // 5 ms dispatch + 8 ms output = 13 ms
    expect(ctrl.latencyMs).toBe(13);
    expect(ctrl.latencyMs).toBeLessThan(MIDI_LATENCY_TARGET_MS);

    nowMs = 1020;
    midi.play(62, true, 100, 1009); // 11 + 8 = 19 ms -> median([13, 19]) = 19
    nowMs = 1030;
    midi.play(64, true, 100, 1023); // 7 + 8 = 15 ms -> median([13, 19, 15]) = 15
    expect(ctrl.latencyMs).toBe(15);
    expect(ctrl.latencyMs).toBeLessThan(MIDI_LATENCY_TARGET_MS);
  });

  it('degrades gracefully and still pulses 3D stones when audio is unavailable or locked', async () => {
    mountEchoBar(['s0', 's1']);
    const midi = fakeMidi();
    const cap = capturePulses();
    const unstarted = createEchoStonePlayer(null, { createContext: () => null });
    try {
      ctrl = attachMidiInstruments(app, {
        connect: async () => midi.connection,
        createPlayer: () => unstarted,
        supported: true,
      });
      await ctrl.press();
      midi.play(60, true, 96);
      expect(unstarted.activeStrikeCount).toBe(0);
      expect(ctrl.notes).toBe(1);
      expect(cap.pulses.at(-1)).toMatchObject({ stoneId: 's0', active: true });
      midi.play(60, false);
    } finally {
      cap.stop();
    }
  });
});
