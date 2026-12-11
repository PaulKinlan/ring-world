import { describe, expect, it } from 'vitest';
import { createMidiParser, type MidiNote, midiNoteHz, midiNoteName, parseMidi } from './parser.ts';

// Recorded messages: the byte forms real keyboards send (MIDI 1.0 detailed specification,
// and captures in the Web MIDI spec's examples). Middle C is 0x3C.
const NOTE_ON_C4 = [0x90, 0x3c, 0x64]; // channel 1, C4, velocity 100
const NOTE_OFF_C4 = [0x80, 0x3c, 0x40]; // channel 1, C4, release velocity 64
const NOTE_ON_VEL0 = [0x90, 0x3c, 0x00]; // how most keyboards actually send "key up"

describe('parseMidi', () => {
  it('reads a note on', () => {
    expect(parseMidi(NOTE_ON_C4, 12.5)).toEqual([
      { note: 60, velocity: 100, on: true, channel: 0, at: 12.5 },
    ]);
  });

  it('reads a note off with its release velocity', () => {
    expect(parseMidi(NOTE_OFF_C4)).toEqual([
      { note: 60, velocity: 64, on: false, channel: 0, at: 0 },
    ]);
  });

  it('treats a note on with velocity 0 as a note off', () => {
    expect(parseMidi(NOTE_ON_VEL0)).toEqual([
      { note: 60, velocity: 0, on: false, channel: 0, at: 0 },
    ]);
  });

  it('reads the channel from the status byte', () => {
    expect(parseMidi([0x99, 0x24, 0x7f])[0]).toMatchObject({ channel: 9, note: 36, on: true });
    expect(parseMidi([0x8f, 0x24, 0x00])[0]).toMatchObject({ channel: 15, on: false });
  });

  it('follows running status: a chord sent with one status byte', () => {
    // C major, then all three released as velocity 0, six notes on one status byte.
    const bytes = [0x90, 0x3c, 0x50, 0x40, 0x51, 0x43, 0x52, 0x3c, 0x00, 0x40, 0x00, 0x43, 0x00];
    const notes = parseMidi(bytes);
    expect(notes.map((n) => [n.note, n.velocity, n.on])).toEqual([
      [60, 0x50, true],
      [64, 0x51, true],
      [67, 0x52, true],
      [60, 0, false],
      [64, 0, false],
      [67, 0, false],
    ]);
  });

  it('reads several whole messages in one packet', () => {
    const notes = parseMidi([...NOTE_ON_C4, ...NOTE_OFF_C4, 0x91, 0x45, 0x30]);
    expect(notes.map((n) => [n.channel, n.note, n.on])).toEqual([
      [0, 60, true],
      [0, 60, false],
      [1, 69, true],
    ]);
  });

  it('lets real-time bytes sit inside a message without breaking it', () => {
    // Timing clock (0xF8) and active sensing (0xFE) between the bytes of a note on.
    expect(parseMidi([0x90, 0xf8, 0x3c, 0xfe, 0x64, 0xf8, 0x3e, 0x65])).toMatchObject([
      { note: 60, velocity: 100, on: true },
      { note: 62, velocity: 101, on: true },
    ]);
  });

  it('steps over other channel messages without losing its place', () => {
    const bytes = [
      [0xb0, 0x40, 0x7f], // sustain pedal down (two data bytes)
      [0xe0, 0x00, 0x40], // pitch bend centre (two)
      [0xc0, 0x05], // program change (one)
      [0xd0, 0x33, 0x34], // channel pressure, twice by running status (one each)
      [0xa0, 0x3c, 0x10], // key pressure (two)
      [0x90, 0x3c, 0x64],
    ].flat();
    expect(parseMidi(bytes)).toEqual([{ note: 60, velocity: 100, on: true, channel: 0, at: 0 }]);
  });

  it('skips system exclusive data, and a system message cancels running status', () => {
    // A sysex dump whose data bytes look like notes, then data bytes with no status.
    expect(parseMidi([0x90, 0xf0, 0x7e, 0x3c, 0x64, 0x3c, 0x64, 0xf7, 0x3c, 0x64])).toEqual([]);
    // Song position (0xF2, two data bytes) after a note: its data is not a note either.
    expect(parseMidi([0x90, 0x3c, 0x64, 0xf2, 0x3e, 0x65, 0x3e, 0x65])).toHaveLength(1);
  });

  it('ignores data bytes before any status, and an unfinished message', () => {
    expect(parseMidi([0x3c, 0x64])).toEqual([]);
    expect(parseMidi([0x90, 0x3c])).toEqual([]);
    expect(parseMidi([])).toEqual([]);
  });

  it('drops values that are not bytes and recovers at the next status', () => {
    const bad = [0x90, 0x3c, Number.NaN, 0x64, 0x3e, 300, -1, 1.5, 0x90, 0x40, 0x10];
    expect(parseMidi(bad)).toMatchObject([{ note: 64, velocity: 16, on: true }]);
  });

  it('reads a Uint8Array, as Web MIDI delivers', () => {
    expect(parseMidi(new Uint8Array(NOTE_ON_C4))).toHaveLength(1);
  });
});

describe('createMidiParser', () => {
  it('carries a split message and the running status across calls', () => {
    const p = createMidiParser();
    const got: MidiNote[] = [];
    const emit = (n: MidiNote): void => {
      got.push(n);
    };
    p.push([0x90, 0x3c], 1, emit);
    expect(got).toEqual([]);
    p.push([0x64], 2, emit);
    p.push([0x3e, 0x65], 3, emit); // no status byte: running status from the first call
    expect(got).toEqual([
      { note: 60, velocity: 100, on: true, channel: 0, at: 2 },
      { note: 62, velocity: 101, on: true, channel: 0, at: 3 },
    ]);
  });

  it('forgets everything on reset', () => {
    const p = createMidiParser();
    const got: MidiNote[] = [];
    p.push([0x90, 0x3c], 0, (n) => got.push(n));
    p.reset();
    p.push([0x64, 0x3c, 0x64], 0, (n) => got.push(n));
    expect(got).toEqual([]);
  });

  it('uses 0 for a time that is not a number, and survives a missing emit', () => {
    const p = createMidiParser();
    const got: MidiNote[] = [];
    p.push(NOTE_ON_C4, Number.NaN, (n) => got.push(n));
    expect(got[0]?.at).toBe(0);
    expect(() =>
      p.push(NOTE_ON_C4, 0, undefined as unknown as (n: MidiNote) => void),
    ).not.toThrow();
  });
});

describe('note helpers', () => {
  it('names notes', () => {
    expect(midiNoteName(60)).toBe('C4');
    expect(midiNoteName(69)).toBe('A4');
    expect(midiNoteName(0)).toBe('C-1');
    expect(midiNoteName(127)).toBe('G9');
    expect(midiNoteName(61)).toBe('C#4');
    expect(midiNoteName(128)).toBe('');
    expect(midiNoteName(1.5)).toBe('');
  });

  it('gives equal-tempered pitch', () => {
    expect(midiNoteHz(69)).toBe(440);
    expect(midiNoteHz(57)).toBeCloseTo(220, 9);
    expect(midiNoteHz(60)).toBeCloseTo(261.6256, 3);
    expect(midiNoteHz(Number.NaN)).toBe(0);
  });
});
