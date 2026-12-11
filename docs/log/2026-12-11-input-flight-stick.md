# 2026-12-11: flight stick and throttle profile (task input-flight-stick, #4910)

Claude Code (Fable 5.2), thread "Build MIDI and flight stick support". Idea W7, design 47.
Pull request #5076.

## Why a stick did nothing before

A flight stick appears through the Gamepad API with an empty `mapping`, because the
browser does not know which axis is which. The game's pad code (`capture.ts`) reads only
pads with the `standard` mapping, so a stick was ignored entirely. This task adds the
knowledge of which axis is which; `web-flight-stick` (#4911) connects it to the craft.

## What was built

In `packages/input/src/flight-stick/`:

- `detectStick(gamepad)`: null for standard pads, wheels and arcade sticks; otherwise a
  key for the model (USB vendor and product from the id string, in Chrome's and Firefox's
  forms), a display name, and a profile. Four known devices (Logitech Extreme 3D Pro,
  Thrustmaster T.16000M, T.Flight Hotas X, TWCS Throttle); anything else is taken for a
  stick by its name or by having three or more axes and a button, and gets a profile
  guessed from its axis count (`guessStickProfile`).
- `stickToActions(gamepad, profile, out?)`: pure, no allocation with `out`. Gives roll,
  pitch and yaw in -1..1 (dead zone around the centre, rescaled so full travel is still
  1, then a response curve), throttle in 0..1 as an **absolute lever** (no centre, no
  spring, 3% slack at each end, most levers read -1 fully forward), boost, ascend and
  descend buttons, and the hat switch (which also gives ascend and descend).
- `mergeStickActions`: a separate stick and throttle fly as one, without doubling.
- The default profile and the per-device override shape for the bindings UI:
  `StickOverride` (only what the player changed), `StickOverrides` (by device key),
  `applyStickOverride`, and `sanitizeStickOverride` for values read back from storage.
- Workbench `packages/input/workbench/flight-stick.html` (`pnpm wb input`): every
  connected game device with its raw axes (labelled with the role the profile gives
  them), buttons, and the mapped actions.

Defaults: stick dead zone 0.06 and curve 1.6; twist dead zone 0.12 and curve 1.8 (twist
grips are noisy at rest); pitch is positive with the stick pulled back (nose up).

## Outside the task's files

The task owns `packages/input/src/flight-stick/**`. Also touched:

- `packages/input/src/capture.ts`: `InputHandle.setExternalMove(x, y)`, the way a source
  outside the capture holds the move axes (the throttle lever is forward speed). It adds
  to keyboard, pad and touch and the sum is clamped, so sources do not double; it is let
  go on `releaseAll` (blur, hidden page). Same pattern as `addLook` from the orientation
  task. Tested in `flight-stick/external-move.test.ts`.
- `packages/input/src/index.ts` (exports), the workbench files, the README.

## Tests

`pnpm vitest run --project node src/flight-stick` in `packages/input`: 28 tests. The
three the task names: centre is zero inside the dead zone; full throttle is 1; a twist
axis maps to yaw. Also detection (known, by name, by shape, not wheels), every hat
position, missing and broken axes never giving NaN, overrides in and out of range.

## What the axis numbers rest on, and what was not tried

- **No real device was tried: no agent has one.** The gamepad snapshots in the tests are
  written in the shape Chrome gives (empty mapping, hat on axis 9 reading 9/7 when
  centred), not captured from hardware.
- The axis numbers rest on how Chrome numbers a non-standard device's axes: by what the
  device declares each to be (X 0, Y 1, Z 2, Rx 3, Ry 4, Rz 5, slider 6, hat switch 9),
  as its raw input code does on Windows. So "twist is axis 5, slider is axis 6" follows
  for sticks that report twist as Rz and the lever as a slider, which is my understanding
  of the two sticks in the table; "throttle is axis 2" for the two Thrustmaster throttles
  likewise. **Unverified on hardware, and other platforms may pack axes differently.** A
  wrong guess is what the override shape and #4911's axis chooser are for.
- Tried: the workbench page in headless Chromium with virtual devices (a stand-in for
  `navigator.getGamepads`): a known stick, a standard pad (greyed, not taken) and a
  known throttle; moving the virtual stick moved the right bars. Screenshot:
  `byo-hardware/flight-stick-workbench-virtual-devices.png` in the project's files.
- Issue #4910 carries a request for anyone with a stick: open the workbench, move each
  control, and report the id string and which axis moved.

## Left for later

- WebHID for devices the Gamepad API does not show (choice HW1: not unless a real one
  fails to appear).
- More known devices, as testers report them.
