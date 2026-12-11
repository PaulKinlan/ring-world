# 2026-12-11: play echo stones from a MIDI keyboard (task web-midi-instruments, #4909)

Claude Code (Fable 5.2), thread "Build MIDI and flight stick support". Idea W7, design 47.
Pull request #5056. Flag `midi-instruments`, off by default.

## What was built

- `apps/web/src/midi-instruments/note-to-tone.ts`: `noteToStoneTone(note, scale)`, pure.
  The scale is the ring's music profile (`musicProfileFromRing(spec)` in `@arcward/audio`:
  a tonic and a mode). Middle C plays the tonic an octave above the music's root; a key
  between two scale tones takes the nearer one (the lower on a tie); the far ends of the
  keyboard fold back by octaves into 80 to 2,500 Hz.
- `apps/web/src/midi-instruments/boot.ts`: a "Connect a keyboard" button placed in the
  echo stones bar, next to "Echo-Stone". Pressing it is the only thing that asks Chrome
  for MIDI access. Once connected the button reads "Keyboard: <device name>"; pressing it
  again disconnects. Keyboards plugged in or pulled out later are followed. Each key
  sounds a tone and lights the screen marker of a nearby stone (each scale tone has its
  stone among those in view), for as long as it is held and at least 180 ms. The tone
  takes the timbre of the nearest stone, and follows the effects volume and the mute.
  If the echo stones panel is not on the page the button shows by itself, bottom left.
- `apps/web/src/midi-instruments/tone.ts`: the sound. See "Not the real voice yet".
- `apps/web/src/flags/web-midi-instruments.ts`: registers `midi-instruments`; the code
  loads on demand. No browser storage is used, so nothing was added to `SAVE_SPECS`.

## Not the real voice yet

The echo stone voice in `packages/audio/src/echo-stones` plays whole four-note cadences
inside a worklet and cannot sound one note on demand, and that package is not this
task's. So the keyboard plays a stand-in made from plain Web Audio nodes: a struck tone
with one bell-like upper partial through the two formant bands of the stone's timbre
(same centre frequencies as the voice). Likewise the lighting is on the stones' screen
markers, not the 3D monoliths, whose render bridge has no public way to pulse one stone.
Both are in follow-up issue #5057.

## Tests

- `note-to-tone.test.ts` (Node, 8 tests, written first): every MIDI note 0 to 127 maps
  to a tone of the scale on rings of all four modes; in-scale keys are left alone; ties;
  octaves repeat; bad input never throws.
- `midi-instruments.browser.test.ts` (Chromium, 10 tests): nothing is asked without a
  press (not on mount, panel updates or focus) and exactly once on the press; notes reach
  the synth with the mapped pitch; markers light and go dark; a refusal and a browser
  without Web MIDI each say so; the fallback placement; stop mid-connect; the synth on a
  real audio context (voice limit, same key replaced).

## Tried

Local page (`/r/amber-hollow?flags=midi-instruments`, headless Chromium with WebGPU, in
the cloud container) with a **virtual keyboard**: a stand-in for
`navigator.requestMIDIAccess` that the script plays, driving the real `connectMidi`, the
real mapping and the real synth.

- The button sat in the echo stones bar; the access request count was 0 before the press
  and 1 after; the button then read "Keyboard: Virtual Keys".
- Latency, key to sound (target under 30 ms): the page's own part, from the MIDI event to
  the tone being scheduled, had a median of 0.23 ms over 17 notes. The very first note
  took 44 ms (first use of the audio nodes); every later one was under 1 ms. The rest of
  the path is the device: USB MIDI delivery (about 1 to 3 ms) plus the audio output
  delay, which Chrome reports per machine and which the page adds to its own figure and
  sends once per session as `midi-instruments.latency` after 16 notes. It cannot be
  measured in a container with no sound device.
- **Not tried: a real keyboard, and hearing it.** No agent has either. Issue #4909 carries
  the request. No stones were placed in the try, so marker lighting is covered by the
  browser test only.

Screenshot: `byo-hardware/midi-keyboard-connected-in-page.png` in the project's files.

## Left for later

- Issue #5057: the real voice and the 3D stones.
- A warm-up so the first note is as quick as the rest, if a real try shows it matters.
- Recording what is played (choice HW2: no, for now).
