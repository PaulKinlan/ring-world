import { describe, expect, it, vi } from 'vitest';
import {
  connectMidi,
  type MidiAccessLike,
  type MidiInputLike,
  type MidiMessageLike,
  midiSupported,
} from './connect.ts';
import type { MidiNote } from './parser.ts';

/** A stand-in MIDI input that can be "played". */
function fakeInput(id: string, name: string | null = `Keys ${id}`) {
  const listeners = new Set<(e: MidiMessageLike) => void>();
  const input = {
    id,
    name,
    manufacturer: 'Acme',
    state: 'connected',
    opened: 0,
    addEventListener(_type: 'midimessage', l: (e: MidiMessageLike) => void) {
      listeners.add(l);
    },
    removeEventListener(_type: 'midimessage', l: (e: MidiMessageLike) => void) {
      listeners.delete(l);
    },
    open() {
      input.opened++;
      return Promise.resolve();
    },
    send(bytes: number[], timeStamp = 5) {
      for (const l of [...listeners]) l({ data: new Uint8Array(bytes), timeStamp });
    },
    emit(e: MidiMessageLike) {
      for (const l of [...listeners]) l(e);
    },
    listenerCount: () => listeners.size,
  };
  return input;
}

function fakeAccess(...initial: ReturnType<typeof fakeInput>[]) {
  const map = new Map<string, MidiInputLike>(initial.map((i) => [i.id, i]));
  const listeners = new Set<() => void>();
  const access: MidiAccessLike = {
    inputs: map,
    addEventListener: (_t, l) => void listeners.add(l),
    removeEventListener: (_t, l) => void listeners.delete(l),
  };
  return {
    access,
    plug(input: MidiInputLike) {
      map.set(input.id, input);
      for (const l of [...listeners]) l();
    },
    unplug(id: string) {
      map.delete(id);
      for (const l of [...listeners]) l();
    },
    stateChange() {
      for (const l of [...listeners]) l();
    },
    listenerCount: () => listeners.size,
  };
}

describe('connectMidi', () => {
  it('lists the connected inputs and delivers their notes', async () => {
    const keys = fakeInput('a');
    const { access } = fakeAccess(keys);
    const midi = await connectMidi({ requestAccess: async () => access });
    expect(midi.inputs).toEqual([{ id: 'a', name: 'Keys a', manufacturer: 'Acme' }]);
    expect(keys.opened).toBe(1);

    const got: Array<[MidiNote, string]> = [];
    midi.onNote((n, input) => got.push([n, input.id]));
    keys.send([0x90, 0x3c, 0x64], 100);
    keys.send([0x90, 0x3c, 0x00], 180);
    expect(got).toEqual([
      [{ note: 60, velocity: 100, on: true, channel: 0, at: 100 }, 'a'],
      [{ note: 60, velocity: 0, on: false, channel: 0, at: 180 }, 'a'],
    ]);
  });

  it('asks for access only when called, and once', async () => {
    const { access } = fakeAccess();
    const requestAccess = vi.fn(async () => access);
    expect(requestAccess).not.toHaveBeenCalled();
    await connectMidi({ requestAccess });
    expect(requestAccess).toHaveBeenCalledTimes(1);
  });

  it('passes a refusal on to the caller', async () => {
    const denied = Object.assign(new Error('no'), { name: 'NotAllowedError' });
    await expect(connectMidi({ requestAccess: () => Promise.reject(denied) })).rejects.toBe(denied);
  });

  it('picks up a keyboard plugged in later and drops one pulled out', async () => {
    const a = fakeInput('a');
    const bus = fakeAccess(a);
    const midi = await connectMidi({ requestAccess: async () => bus.access });
    const changes: string[][] = [];
    midi.onInputsChange((list) => changes.push(list.map((i) => i.id)));
    const got: number[] = [];
    midi.onNote((n) => got.push(n.note));

    const b = fakeInput('b');
    bus.plug(b);
    expect(midi.inputs.map((i) => i.id)).toEqual(['a', 'b']);
    b.send([0x90, 0x40, 0x50]);
    expect(got).toEqual([64]);

    bus.unplug('a');
    expect(midi.inputs.map((i) => i.id)).toEqual(['b']);
    expect(a.listenerCount()).toBe(0);
    a.send([0x90, 0x41, 0x50]);
    expect(got).toEqual([64]);
    expect(changes).toEqual([['a', 'b'], ['b']]);
  });

  it('follows a port whose state turns to disconnected, and its return', async () => {
    const a = fakeInput('a');
    const bus = fakeAccess(a);
    const midi = await connectMidi({ requestAccess: async () => bus.access });
    a.state = 'disconnected';
    bus.stateChange();
    expect(midi.inputs).toEqual([]);
    expect(a.listenerCount()).toBe(0);
    a.state = 'connected';
    bus.stateChange();
    expect(midi.inputs.map((i) => i.id)).toEqual(['a']);
    expect(a.listenerCount()).toBe(1);
  });

  it('does not report a change, or listen twice, when nothing changed', async () => {
    const a = fakeInput('a');
    const bus = fakeAccess(a);
    const midi = await connectMidi({ requestAccess: async () => bus.access });
    const before = midi.inputs;
    const cb = vi.fn();
    midi.onInputsChange(cb);
    bus.stateChange(); // e.g. the port going from closed to open
    expect(cb).not.toHaveBeenCalled();
    expect(midi.inputs).toBe(before);
    expect(a.listenerCount()).toBe(1);
  });

  it('re-attaches when the same id comes back as a new object', async () => {
    const first = fakeInput('a');
    const bus = fakeAccess(first);
    const midi = await connectMidi({ requestAccess: async () => bus.access });
    const second = fakeInput('a');
    bus.plug(second);
    expect(first.listenerCount()).toBe(0);
    expect(second.listenerCount()).toBe(1);
    expect(midi.inputs).toHaveLength(1);
  });

  it('keeps running status apart for each input', async () => {
    const a = fakeInput('a');
    const b = fakeInput('b');
    const { access } = fakeAccess(a, b);
    const midi = await connectMidi({ requestAccess: async () => access });
    const got: number[] = [];
    midi.onNote((n) => got.push(n.note));
    a.send([0x90, 0x3c]); // half a message on a
    b.send([0x90, 0x40, 0x50]); // a whole one on b
    a.send([0x64]); // the rest on a
    expect(got).toEqual([64, 60]);
  });

  it('uses the clock when a message has no time stamp, and ignores one with no data', async () => {
    const a = fakeInput('a');
    const { access } = fakeAccess(a);
    const midi = await connectMidi({ requestAccess: async () => access, now: () => 42 });
    const got: number[] = [];
    midi.onNote((n) => got.push(n.at));
    a.send([0x90, 0x3c, 0x64], 0);
    a.send([0x90, 0x3c, 0x64], Number.NaN);
    expect(got).toEqual([42, 42]);
    a.emit({ data: null, timeStamp: 1 });
    a.emit({});
    expect(got).toHaveLength(2);
  });

  it('gives a name to a device that has none', async () => {
    const { access } = fakeAccess(fakeInput('a', null), fakeInput('b', '  '));
    const midi = await connectMidi({ requestAccess: async () => access });
    expect(midi.inputs.map((i) => i.name)).toEqual(['MIDI input', 'MIDI input']);
  });

  it('unsubscribes, and close stops everything', async () => {
    const a = fakeInput('a');
    const bus = fakeAccess(a);
    const midi = await connectMidi({ requestAccess: async () => bus.access });
    const cb = vi.fn();
    const off = midi.onNote(cb);
    a.send([0x90, 0x3c, 0x64]);
    off();
    a.send([0x90, 0x3c, 0x64]);
    expect(cb).toHaveBeenCalledTimes(1);

    const cb2 = vi.fn();
    midi.onNote(cb2);
    midi.close();
    midi.close();
    expect(a.listenerCount()).toBe(0);
    expect(bus.listenerCount()).toBe(0);
    expect(midi.inputs).toEqual([]);
    a.send([0x90, 0x3c, 0x64]);
    bus.plug(fakeInput('b'));
    expect(cb2).not.toHaveBeenCalled();
    expect(midi.onNote(cb2)).toBeTypeOf('function');
  });

  it('rejects with NotSupportedError where there is no Web MIDI', async () => {
    // Node has no navigator.requestMIDIAccess.
    expect(midiSupported()).toBe(false);
    await expect(connectMidi()).rejects.toMatchObject({ name: 'NotSupportedError' });
  });
});
