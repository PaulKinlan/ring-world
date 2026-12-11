// Web MIDI access with hot-plug (task input-midi, design 47). Main thread only: Web MIDI
// is a page API. `connectMidi()` is what asks Chrome for permission, so call it from a
// press ("Connect a keyboard"), never on page load.
//
// Every connected input is listened to; keyboards plugged in later are picked up and ones
// pulled out are dropped, with `onInputsChange` telling the page. Notes from all inputs
// arrive through one `onNote`, each input with its own parser (running status is per wire).
import { createMidiParser, type MidiNote, type MidiParser } from './parser.ts';

/** A connected MIDI input, for showing in a panel. */
export interface MidiInputInfo {
  readonly id: string;
  /** The device's name, or 'MIDI input' when it gives none. */
  readonly name: string;
  readonly manufacturer: string;
}

/** The parts of a `midimessage` event that are read. */
export interface MidiMessageLike {
  readonly data?: ArrayLike<number> | null;
  readonly timeStamp?: number;
}

/** The parts of a `MIDIInput` that are used. A real `MIDIInput` fits. */
export interface MidiInputLike {
  readonly id: string;
  readonly name?: string | null;
  readonly manufacturer?: string | null;
  /** 'connected' or 'disconnected'. Missing counts as connected. */
  readonly state?: string;
  addEventListener(type: 'midimessage', listener: (e: MidiMessageLike) => void): void;
  removeEventListener(type: 'midimessage', listener: (e: MidiMessageLike) => void): void;
  open?(): Promise<unknown>;
}

/** The parts of a `MIDIAccess` that are used. A real `MIDIAccess` fits. */
export interface MidiAccessLike {
  readonly inputs: { forEach(cb: (input: MidiInputLike) => void): void };
  addEventListener(type: 'statechange', listener: () => void): void;
  removeEventListener(type: 'statechange', listener: () => void): void;
}

export interface ConnectMidiOptions {
  /**
   * Asks for MIDI access. Default `navigator.requestMIDIAccess()` with no system exclusive
   * access (notes do not need it, and the permission prompt is milder without it).
   */
  requestAccess?: () => Promise<MidiAccessLike>;
  /** Clock for messages without a usable `timeStamp`. Default `performance.now`. */
  now?: () => number;
}

export interface MidiConnection {
  /** The inputs connected right now. A new array each time the set changes. */
  readonly inputs: readonly MidiInputInfo[];
  /** Calls `cb` for every key down and key up on any input. Returns the unsubscribe. */
  onNote(cb: (note: MidiNote, input: MidiInputInfo) => void): () => void;
  /** Calls `cb` when a keyboard is plugged in or pulled out. Returns the unsubscribe. */
  onInputsChange(cb: (inputs: readonly MidiInputInfo[]) => void): () => void;
  /** Stops listening and drops every callback. Safe to call twice. */
  close(): void;
}

/** True where the browser has Web MIDI at all (Chrome and Edge; Firefox; not Safari). */
export function midiSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof (navigator as { requestMIDIAccess?: unknown }).requestMIDIAccess === 'function'
  );
}

interface Held {
  readonly input: MidiInputLike;
  readonly info: MidiInputInfo;
  readonly parser: MidiParser;
  readonly listener: (e: MidiMessageLike) => void;
}

/**
 * Asks for MIDI access and starts listening to every connected input. Rejects when the
 * browser has no Web MIDI (`NotSupportedError`) or the player says no (`NotAllowedError`
 * or `SecurityError`, as Chrome reports it).
 */
export async function connectMidi(options: ConnectMidiOptions = {}): Promise<MidiConnection> {
  const request =
    options.requestAccess ??
    ((): Promise<MidiAccessLike> => {
      if (!midiSupported()) {
        const err = new Error('This browser has no Web MIDI.');
        err.name = 'NotSupportedError';
        return Promise.reject(err);
      }
      return navigator.requestMIDIAccess() as unknown as Promise<MidiAccessLike>;
    });
  const now =
    options.now ?? ((): number => (typeof performance !== 'undefined' ? performance.now() : 0));
  const access = await request();

  const held = new Map<string, Held>();
  const noteCbs = new Set<(note: MidiNote, input: MidiInputInfo) => void>();
  const inputCbs = new Set<(inputs: readonly MidiInputInfo[]) => void>();
  let inputs: readonly MidiInputInfo[] = [];
  let closed = false;

  const attach = (input: MidiInputLike): void => {
    const info: MidiInputInfo = {
      id: input.id,
      name: input.name?.trim() || 'MIDI input',
      manufacturer: input.manufacturer?.trim() || '',
    };
    const parser = createMidiParser();
    const emit = (note: MidiNote): void => {
      for (const cb of noteCbs) cb(note, info);
    };
    const listener = (e: MidiMessageLike): void => {
      if (closed || !e?.data) return;
      const t = e.timeStamp;
      parser.push(e.data, typeof t === 'number' && Number.isFinite(t) && t > 0 ? t : now(), emit);
    };
    input.addEventListener('midimessage', listener);
    // Chrome opens a port when a listener is added; the spec only promises that for the
    // `onmidimessage` property, so ask as well. A failure shows as a silent keyboard, and
    // the port's own state change will bring us back here.
    try {
      void input.open?.().catch(() => {});
    } catch {
      // A stand-in without a promise: nothing to do.
    }
    held.set(input.id, { input, info, parser, listener });
  };

  const detach = (h: Held): void => {
    h.input.removeEventListener('midimessage', h.listener);
    h.parser.reset();
    held.delete(h.input.id);
  };

  /** Brings `held` in line with the access object's inputs. True if the set changed. */
  const sync = (): boolean => {
    const present = new Map<string, MidiInputLike>();
    access.inputs.forEach((input) => {
      if (input && typeof input.id === 'string' && (input.state ?? 'connected') === 'connected') {
        present.set(input.id, input);
      }
    });
    let changed = false;
    for (const h of [...held.values()]) {
      // Gone, or the same id on a new object (unplugged and plugged back in).
      if (present.get(h.input.id) !== h.input) {
        detach(h);
        changed = true;
      }
    }
    for (const input of present.values()) {
      if (!held.has(input.id)) {
        attach(input);
        changed = true;
      }
    }
    if (changed) inputs = [...held.values()].map((h) => h.info);
    return changed;
  };

  const onState = (): void => {
    if (closed || !sync()) return;
    for (const cb of inputCbs) cb(inputs);
  };

  sync();
  access.addEventListener('statechange', onState);

  return {
    get inputs() {
      return inputs;
    },
    onNote(cb) {
      if (closed || typeof cb !== 'function') return () => {};
      noteCbs.add(cb);
      return () => {
        noteCbs.delete(cb);
      };
    },
    onInputsChange(cb) {
      if (closed || typeof cb !== 'function') return () => {};
      inputCbs.add(cb);
      return () => {
        inputCbs.delete(cb);
      };
    },
    close() {
      if (closed) return;
      closed = true;
      access.removeEventListener('statechange', onState);
      for (const h of [...held.values()]) detach(h);
      inputs = [];
      noteCbs.clear();
      inputCbs.clear();
    },
  };
}
