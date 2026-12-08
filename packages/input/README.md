# @arcward/input

Main-thread keyboard and mouse capture for Arcward (task `input`, issue #16). It writes the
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
- **Releases everything** held on window `blur`, when the page is hidden, and on
  `setBindings` (a held key may mean something else afterwards). Look and wheel totals
  are kept.
- `moveX`/`moveY` are -1, 0 or 1 per axis; diagonals are not normalised here (the sim
  limits the move vector's length, and a gamepad stick will feed the same fields later).

## Bindings

`Bindings` maps each action to a list of codes. Actions: `moveForward`, `moveBack`,
`moveLeft`, `moveRight`, `run`, `jump`, `flyToggle`, `survey`, `crouch`,
`releasePointer`. Defaults: WASD or arrows move, Shift run, Space jump, F fly toggle,
E survey, Ctrl or C crouch, Esc release. `flyToggle` is a held bit; the sim acts on its
rising edge.

## Not here yet

Gamepad, touch and the remapping UI (design 26 and 30, later tasks).

## Budget

1,000 events handled in under 2 ms on the main thread; measured by the budget test in
`src/input.browser.test.ts` (numbers in `docs/log/2026-12-08-input.md`).
