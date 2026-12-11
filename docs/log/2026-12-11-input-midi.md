# 2026-12-11: MIDI keyboards as an input source (task input-midi, #4908)

Claude Code (Fable 5.2), thread "Build MIDI and flight stick support". Idea W7, design 47.
Pull request #5047.

## What was built

- `packages/input/src/midi/parser.ts`: `createMidiParser()` (one per input, keeps state
  between packets) and `parseMidi(bytes)` (one packet). Pure. Emits
  `{ note, velocity, on, channel, at }` for note on and note off only. Handles velocity 0
  as off, running status, several messages in one packet, a message split across packets,
  real-time bytes in the middle of a message, and steps over pedals, pitch bend, program
  change, pressure and system exclusive data without losing its place. Also
  `midiNoteName(60) === 'C4'` and `midiNoteHz(69) === 440`.
- `packages/input/src/midi/connect.ts`: `connectMidi()` resolves to
  `{ inputs, onNote(cb), onInputsChange(cb), close() }`. It is the call that makes Chrome
  ask for permission, so it must be made from a press. It listens to every connected
  input, picks up keyboards plugged in later, drops ones pulled out, and tells the page
  through `onInputsChange`. No system exclusive access is asked for. `midiSupported()`
  says whether the browser has Web MIDI at all.
- Workbench `packages/input/workbench/midi.html` (`pnpm wb input`, then
  `/wb/input/midi.html`): five octaves of keys, one lights per held note, the list of
  connected inputs, a log with the time from device to page for each note, and "Play
  recorded notes", which sends recorded bytes through the same parser for anyone without
  a keyboard.

`channel` and `onInputsChange` are additions to the shape in the task file
(`{ note, velocity, on, at }`, `{ inputs, onNote, close }`): the page needs the second to
show what is plugged in, and the first costs nothing.

## Tests

`pnpm vitest run --project node src/midi` in `packages/input`: 29 tests, written before
the code they cover (parser first, as the task says). The parser tests use the byte forms
keyboards send, from the MIDI 1.0 specification. The access wrapper is tested against a
stand-in access object: hot-plug, a port turning `disconnected` and back, the same id
returning as a new object, running status kept apart per input, a refusal passed on, and
no access request until `connectMidi()` is called.

## Tried, and not tried

- Tried: the workbench page in headless Chromium in the cloud container. 61 keys drawn;
  "Play recorded notes" lit G4, C5 and E5 together from one running-status packet with a
  clock byte inside it, and all keys were dark at the end (10 note events). Screenshot:
  `byo-hardware/midi-workbench-recorded-chord.png` in the project's shared files.
- **Not tried: a real or virtual MIDI device.** The container has no sound system at all
  (no `/dev/snd`), so `navigator.requestMIDIAccess()` fails there with "Platform dependent
  initialization failed" even with the permission granted, and a virtual MIDI port cannot
  be made. The Connect path is covered only by the stand-in tests. The task's definition
  of done asks for a device try, so the issue carries a request for someone with a
  keyboard: open `/wb/input/midi.html`, press Connect, play, pull the cable, plug it back.

## Outside the task's files

The task owns `packages/input/src/midi/**`. Also touched, as the orientation task did:
`packages/input/src/index.ts` (the exports, the only way another package may import this),
`packages/input/workbench/midi.{html,ts}` (the workbench step), `packages/input/README.md`
(a short section), and design 47's status line.

## Left for later

- Making sound and the "Connect a keyboard" button: `web-midi-instruments` (#4909), next.
- Sustain pedal, pitch bend and MIDI output are read past, not reported. Nothing needs
  them yet.
