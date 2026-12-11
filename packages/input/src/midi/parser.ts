// MIDI byte parser (task input-midi, design 47). Pure: bytes in, note events out, so it is
// tested in Node against recorded messages. It reads only what a keyboard's keys send
// (note on and note off) and steps correctly over everything else, so a controller that
// also sends pedals, pitch bend, clock or system exclusive data does not confuse it.
//
// Web MIDI hands over whole messages, but some drivers and adapters pass on the wire form:
// several messages in one packet, "running status" (the status byte left out when it
// repeats), and real-time bytes in the middle of a message. All three are handled.

/** One key going down or coming up. */
export interface MidiNote {
  /** MIDI note number, 0..127. 60 is middle C, 69 is the A above it (440 Hz). */
  readonly note: number;
  /** How hard, 0..127. For a key coming up this is the release velocity (often 0 or 64). */
  readonly velocity: number;
  /** True for a key going down. A note on with velocity 0 is a key coming up: false. */
  readonly on: boolean;
  /** MIDI channel, 0..15. */
  readonly channel: number;
  /** When, in ms on the `performance.now()` clock (the MIDI event's `timeStamp`). */
  readonly at: number;
}

export interface MidiParser {
  /**
   * Reads bytes and calls `emit` once per note on or note off, in order. State carries
   * over between calls, so a message may be split across two calls.
   */
  push(bytes: ArrayLike<number>, at: number, emit: (note: MidiNote) => void): void;
  /** Forgets any half-read message and the running status (after a device is unplugged). */
  reset(): void;
}

const NOTE_OFF = 0x80;
const NOTE_ON = 0x90;
const PROGRAM_CHANGE = 0xc0;
const CHANNEL_PRESSURE = 0xd0;
const SYSEX_START = 0xf0;
const REAL_TIME_FIRST = 0xf8;

/** A parser for one device's byte stream. Use one per input: running status is per wire. */
export function createMidiParser(): MidiParser {
  /** The status that applies to the next data bytes, or 0 when there is none. */
  let status = 0;
  /** The first data byte of a two-byte message, or -1 when waiting for it. */
  let first = -1;

  return {
    push(bytes, at, emit) {
      if (!bytes || typeof emit !== 'function') return;
      const time = Number.isFinite(at) ? at : 0;
      const n = bytes.length >>> 0;
      for (let i = 0; i < n; i++) {
        const raw = bytes[i];
        if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > 0xff) {
          // Not a byte: the stream cannot be trusted from here until the next status.
          status = 0;
          first = -1;
          continue;
        }
        // Real-time bytes (clock, active sensing) may come anywhere and change nothing.
        if (raw >= REAL_TIME_FIRST) continue;
        if (raw >= 0x80) {
          // A status byte. System messages (0xF0..0xF7) cancel running status; their data
          // bytes, including a whole system exclusive dump, are then skipped as "no status".
          status = raw >= SYSEX_START ? 0 : raw;
          first = -1;
          continue;
        }
        if (status === 0) continue;
        const kind = status & 0xf0;
        if (kind === PROGRAM_CHANGE || kind === CHANNEL_PRESSURE) continue; // one data byte
        if (first < 0) {
          first = raw;
          continue;
        }
        const note = first;
        first = -1; // running status: the next data byte starts a new message
        if (kind === NOTE_ON) {
          emit({ note, velocity: raw, on: raw > 0, channel: status & 0x0f, at: time });
        } else if (kind === NOTE_OFF) {
          emit({ note, velocity: raw, on: false, channel: status & 0x0f, at: time });
        }
      }
    },
    reset() {
      status = 0;
      first = -1;
    },
  };
}

/** Parses one self-contained packet. For tests and tools; live input keeps a parser. */
export function parseMidi(bytes: ArrayLike<number>, at = 0): MidiNote[] {
  const out: MidiNote[] = [];
  createMidiParser().push(bytes, at, (n) => out.push(n));
  return out;
}

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

/** 'C4' for 60, 'A4' for 69. Out-of-range or non-integer input gives ''. */
export function midiNoteName(note: number): string {
  if (!Number.isInteger(note) || note < 0 || note > 127) return '';
  return `${NAMES[note % 12]}${Math.floor(note / 12) - 1}`;
}

/** Equal-tempered frequency of a MIDI note, Hz, with A4 (69) at 440. */
export function midiNoteHz(note: number): number {
  if (!Number.isFinite(note)) return 0;
  return 440 * 2 ** ((note - 69) / 12);
}
