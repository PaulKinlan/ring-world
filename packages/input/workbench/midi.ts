// Workbench for task input-midi (design 47): lights a key per note from any connected MIDI
// keyboard. Open /wb/input/midi.html (`pnpm dev`; Web MIDI needs HTTPS or localhost).
// Dev builds expose `globalThis.__midiWorkbench` so a test can read what is lit.
import {
  connectMidi,
  createMidiParser,
  type MidiConnection,
  type MidiNote,
  midiNoteName,
  midiSupported,
} from '../src/index.ts';

const LOW = 36; // C2
const HIGH = 96; // C7
const BLACK = new Set([1, 3, 6, 8, 10]);
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const keysEl = $<HTMLDivElement>('keys');
const logEl = $<HTMLPreElement>('log');
const statusEl = $<HTMLSpanElement>('status');
const devicesEl = $<HTMLUListElement>('devices');
const connectBtn = $<HTMLButtonElement>('connect');
const disconnectBtn = $<HTMLButtonElement>('disconnect');
const demoBtn = $<HTMLButtonElement>('demo');

const keyEls = new Map<number, HTMLElement>();
const down = new Set<number>();
const lines: string[] = [];
let midi: MidiConnection | undefined;
let count = 0;

function buildKeys(): void {
  let whites = 0;
  for (let n = LOW; n <= HIGH; n++) if (!BLACK.has(n % 12)) whites++;
  const w = 100 / whites;
  let i = 0;
  for (let n = LOW; n <= HIGH; n++) {
    const el = document.createElement('div');
    const black = BLACK.has(n % 12);
    el.className = `key ${black ? 'black' : 'white'}`;
    el.dataset.note = String(n);
    if (black) {
      el.style.left = `${i * w - w * 0.3}%`;
      el.style.width = `${w * 0.6}%`;
    } else {
      el.style.left = `${i * w}%`;
      el.style.width = `${w}%`;
      if (n % 12 === 0) el.innerHTML = `<span>${midiNoteName(n)}</span>`;
      i++;
    }
    keysEl.append(el);
    keyEls.set(n, el);
  }
}

function onNote(note: MidiNote, from: string): void {
  count++;
  if (note.on) down.add(note.note);
  else down.delete(note.note);
  // Notes outside the drawn range light the nearest same-named key, so nothing is silent.
  let shown = note.note;
  while (shown < LOW) shown += 12;
  while (shown > HIGH) shown -= 12;
  keyEls.get(shown)?.classList.toggle('down', note.on);
  const lag = performance.now() - note.at;
  lines.unshift(
    `${String(count).padStart(4)}  ${note.on ? 'down' : 'up  '}  ${midiNoteName(note.note).padEnd(4)} ` +
      `note ${String(note.note).padStart(3)}  vel ${String(note.velocity).padStart(3)}  ` +
      `ch ${String(note.channel + 1).padStart(2)}  ${from}` +
      (from === 'recorded' ? '' : `  (${lag.toFixed(1)} ms from device to page)`),
  );
  lines.length = Math.min(lines.length, 14);
  logEl.textContent = lines.join('\n');
}

function showDevices(): void {
  devicesEl.replaceChildren(
    ...(midi?.inputs ?? []).map((d) => {
      const li = document.createElement('li');
      li.textContent = d.manufacturer ? `${d.name} (${d.manufacturer})` : d.name;
      return li;
    }),
  );
  if (!midi) return;
  const n = midi.inputs.length;
  statusEl.textContent =
    n === 0
      ? 'Connected, but no MIDI keyboard is plugged in. Plug one in: it will appear here.'
      : `Listening to ${n} MIDI input${n === 1 ? '' : 's'}. Play something.`;
}

async function connect(): Promise<void> {
  connectBtn.disabled = true;
  statusEl.textContent = 'Asking Chrome for MIDI access…';
  try {
    midi = await connectMidi();
    midi.onNote((note, input) => onNote(note, input.name));
    midi.onInputsChange(showDevices);
    disconnectBtn.disabled = false;
    showDevices();
  } catch (err) {
    connectBtn.disabled = false;
    const name = err instanceof Error ? err.name : '';
    statusEl.textContent =
      name === 'NotSupportedError'
        ? 'This browser has no Web MIDI. Try Chrome or Edge.'
        : name === 'NotAllowedError' || name === 'SecurityError'
          ? 'MIDI access was not allowed. Allow it from the icon in the address bar, then press Connect.'
          : `Could not get MIDI access: ${err instanceof Error ? err.message : String(err)}`;
  }
}

function disconnect(): void {
  midi?.close();
  midi = undefined;
  for (const n of down) keyEls.get(n)?.classList.remove('down');
  down.clear();
  connectBtn.disabled = !midiSupported();
  disconnectBtn.disabled = true;
  devicesEl.replaceChildren();
  statusEl.textContent = 'Disconnected.';
}

/**
 * Recorded bytes, the forms keyboards really send: plain note on and off, velocity 0 as
 * off, a chord on running status with a clock byte in the middle, and a pedal message.
 */
const RECORDED: ReadonlyArray<readonly [number, readonly number[]]> = [
  [0, [0x90, 0x3c, 0x64]],
  [250, [0x80, 0x3c, 0x40]],
  [250, [0x90, 0x40, 0x50]],
  [500, [0x90, 0x40, 0x00]],
  [500, [0xb0, 0x40, 0x7f]],
  [500, [0x90, 0x43, 0x58, 0xf8, 0x48, 0x60, 0x4c, 0x68]],
  [1100, [0x43, 0x00, 0x48, 0x00, 0x4c, 0x00]],
];

function playRecorded(): void {
  const parser = createMidiParser();
  demoBtn.disabled = true;
  for (const [delay, bytes] of RECORDED) {
    setTimeout(() => {
      parser.push(bytes, performance.now(), (n) => onNote(n, 'recorded'));
    }, delay);
  }
  setTimeout(() => {
    demoBtn.disabled = false;
  }, 1200);
}

buildKeys();
connectBtn.addEventListener('click', () => void connect());
disconnectBtn.addEventListener('click', disconnect);
demoBtn.addEventListener('click', playRecorded);
if (!midiSupported()) {
  connectBtn.disabled = true;
  statusEl.textContent = 'This browser has no Web MIDI. Try Chrome or Edge.';
}
(globalThis as { __midiWorkbench?: unknown }).__midiWorkbench = {
  down: () => [...down].sort((a, b) => a - b),
  count: () => count,
  inputs: () => midi?.inputs ?? [],
};
