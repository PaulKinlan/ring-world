# @arcward/input

Main-thread keyboard, mouse and gamepad capture for Arcward (task `input`, issue #16). It writes the
shared `InputSnapshot` from `@arcward/core`; the sim and render workers read it.

```ts
import { defaultBindings, startInput } from '@arcward/input';
import { INPUT_SNAPSHOT_BYTES } from '@arcward/core';

const buffer = new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES); // or ArrayBuffer for the copy fallback
const input = startInput(canvas, buffer, { bindings: defaultBindings });
// input.setBindings(...); input.stop();
```

## What it does

- **Every event writes the snapshot** straight away (one seqlock write, no allocation), so
  the render worker sees new look movement on its next frame. `onPublish` runs after each
  write; the copy fallback uses it to post the buffer.
- **Keys by physical position** (`KeyboardEvent.code`): WASD works on AZERTY too. Key
  repeats are ignored. Bound keys have their browser default suppressed, except in text
  fields, which never drive the game.
- **Mouse buttons** bind as `Mouse0` (left), `Mouse1` (middle), `Mouse2` (right).
- **Look** comes from `pointerrawupdate` where the browser has it (Chrome), else
  `pointermove`, and only while pointer lock is held (`lookRequiresLock: false` for tools).
  `lookAccumX/Y` are running totals in pixels and never reset; readers take differences.
- **Wheel** adds to `wheelAccum` in pixels (lines are 16, pages 800). **Positive means the
  wheel rolled away from the player (up)**, which the sim reads as "fly faster".
- **Pointer lock** is requested on click with `unadjustedMovement` (raw mouse input), with
  a plain lock as fallback. The click that takes the lock fires no bound action. The `pointerLocked` button bit mirrors it. Esc (the
  `releasePointer` action) releases it; the browser also does that on its own.
- **Releases everything** held on window `blur`, when the page is hidden, on
  `setBindings` (a held key may mean something else afterwards), and via
  `input.releaseAll()` (for overlay sheets taking focus). Monotonic look, wheel, and
  discrete press-counter totals (`jumpPresses`, `flyTogglePresses`, `surveyPresses`)
  are kept.
- `moveX`/`moveY` are -1, 0 or 1 per axis; diagonals are not normalised here (the sim
  limits the move vector's length, and a gamepad stick will feed the same fields later).

- **Gamepad** (decision `2026-12-08-gamepad-in-m1`): standard-mapping pads only. Left
  stick adds to `moveX/moveY` (stick up = forward), clamped to -1..1 with the keys.
  Right stick adds to `lookAccumX/Y` as if it were mouse movement: 1,200 px/s at full
  tilt, squared response curve. Radial dead zone 0.15. Buttons bind as `Pad<n>`
  (standard index, see `PAD`). D-pad up/down (`speedUp`/`speedDown`) add or take
  `SPEED_STEP` (one wheel notch) from `wheelAccum` per press. Several pads add up.
  Pads are polled on animation frames only while one is connected, and at most one
  snapshot write happens per poll. Pass `gamepad: { autoPoll: false }` and call
  `handle.pollGamepads()` from your own loop, or `gamepad: false` to turn it off.

## Bindings

`Bindings` maps each action to a list of codes. Actions: `moveForward`, `moveBack`,
`moveLeft`, `moveRight`, `run`, `jump`, `flyToggle`, `survey`, `crouch`,
`releasePointer`, `speedUp`, `speedDown`, `lookUp`, `lookDown`, `lookLeft`, `lookRight`,
`togglePointerLock`, `holdReleasePointer`. Defaults: WASD or arrows move, Shift run, Space jump, F fly toggle,
E survey, Ctrl or C crouch, Esc release. Pad: A jump, left stick click run, B crouch,
X survey, Y fly toggle, d-pad up/down fly speed. `buttons` always reflects the current
held state with no tap latch; `jump`, `flyToggle`, and `survey` also increment wrapping
`uint32` press counters on each unheld-to-held transition so the sim never misses fast taps.

Ctrl, Alt/Option, Meta and AltGraph shortcuts stay with the browser. Use C to start
moving while crouched; Ctrl+W does not start forward movement. Holding Alt alone
temporarily releases pointer lock, and releasing it requests lock again. Plain Tab
toggles an established lock; modified Tab stays native.

## MIDI keyboards

Task `input-midi` (design 47). `connectMidi()` asks Chrome for MIDI access (call it from a
press, never on load) and resolves to `{ inputs, onNote(cb), onInputsChange(cb), close() }`.
Notes arrive as `{ note, velocity, on, channel, at }`; keyboards plugged in later are picked
up. `createMidiParser()` / `parseMidi()` are the pure byte parser. Notes do not go into the
input snapshot: they are for the page (the echo stones). Workbench: `/wb/input/midi.html`.

## Flight sticks and throttles

Task `input-flight-stick` (design 47). A stick has no standard mapping, so the pad code
above ignores it. `detectStick(gamepad)` recognises one and gives a profile (which axis is
roll, pitch, yaw twist and throttle); `stickToActions(gamepad, profile, out)` gives roll,
pitch, yaw in -1..1 and the throttle as an absolute 0..1 lever. `StickOverride` is what a
bindings UI stores per device. `InputHandle.setExternalMove(x, y)` is how the page feeds
the result into the move axes. Workbench: `/wb/input/flight-stick.html`.

## Not here yet

Gamepad settings UI and per-pad button glyphs (design 26 and 30, later tasks). Touch
(`integration/touch-api.ts`) and the remapping UI (`options-drawer/bindings-editor.ts`,
`input/rebind.ts`) have landed.

## Budget

1,000 events handled in under 2 ms on the main thread, and a gamepad poll well under 0.1 ms; measured by the budget test in
`src/input.browser.test.ts` (numbers in `docs/log/2026-12-08-input.md`).
