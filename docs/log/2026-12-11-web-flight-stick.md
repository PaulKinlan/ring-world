# 2026-12-11: fly craft with a flight stick (task web-flight-stick, #4911)

Claude Code (Fable 5.2), thread "Build MIDI and flight stick support". Idea W7, design 47.
Pull request #5079. Flag `flight-stick`, off by default.

## What was built

- `apps/web/src/flight-stick/mapping.ts`: `stickFlightInput(actions, { hasYaw, dtMs })`,
  pure. The craft in the sim is flown with the input every device feeds (move axes, look,
  three held buttons), so the stick feeds those:
  throttle lever to forward; twist to turn (600 look pixels a second at full twist, about
  86 degrees a second); stick sideways to slide (or to turn, on a stick with no twist);
  stick back and forward to nose up and down; trigger to boost; hat up and down (or the
  two buttons) to climb and descend. A resting stick gives all zeros.
- `apps/web/src/flight-stick/boot.ts`: reads the sticks each frame **only while one is
  connected** (started by the browser's `gamepadconnected` event, or a stick already
  there at start; ended when the last one goes). Feeds the game through
  `InputHandle.setExternalMove`, `addLook` and `setVirtualAction`, and only while a
  Flycycle or Ship is being flown (from the craft telemetry), the page is visible and no
  dialog is open. On foot the stick does nothing. A separate stick and throttle fly as
  one.
- The "Flight stick" section in the controls guide (?): the device's name and whether it
  is a recognised model, a live bar for each of left/right, nose, twist and throttle, an
  axis chooser for each ("None" for twist and throttle), an Invert box for each, and
  "Reset this stick". Changes are kept per stick model in localStorage
  `arcward.flight-stick.v1` (`store.ts`), registered in the save registry as a setting
  (one line in `apps/web/src/save-registry/stores.ts`, outside the task's folder, as the
  registry requires).
- `apps/web/src/flags/web-flight-stick.ts`: registers `flight-stick`; code loads on
  demand.

The guide's dialog belongs to `apps/web/src/controls-guide`, not this task, so the
section is appended to it from here (found by its class, joined when the guide first
opens) instead of editing the guide.

## Tests

- `mapping.test.ts` (Node, 8 tests): a resting stick asks for nothing; throttle, twist,
  nose, no-twist sticks, the frame-time cap, buttons.
- `flight-stick.browser.test.ts` (Chromium, 9 tests). The two the task names: **with no
  stick nothing changes** (no look, no buttons, no per-frame loop, a standard gamepad left
  alone), and **stick and keyboard combine without doubling** (a real input capture: W
  with the lever fully forward reads 1, not 2; half throttle plus W reads 1; unplugging
  leaves the keyboard alone). Also: flying, hands off on foot and under a dialog, the
  guide section and its live bars, invert and re-map and their storage, reset, clean-up.

## Tried

Local page (`/r/amber-hollow?flags=flight-stick`, headless Chromium with WebGPU, cloud
container) with a **virtual stick**: a stand-in for `navigator.getGamepads` in the shape
Chrome reports a Logitech Extreme 3D Pro, moved by the script.

- On foot, lever fully forward and twist hard over for 1.5 s: position and heading did
  not change.
- The controls guide showed "Flight stick", "Logitech Extreme 3D Pro, Recognised stick.
  10 axes", and bars that followed the stick (0.41, -0.20, 0.00, 66%). Screenshot:
  `byo-hardware/flight-stick-in-controls-guide.png` in the project's files.
- After choosing Flycycle in the page: lever forward and twist right for 3 s moved the
  craft 76 m and turned it right by about 2.4 radians; lever back and twist centred, the
  heading stayed still.
- **Not tried: a real stick.** No agent has one, and the axis numbers for real devices
  are unverified (see the input-flight-stick log). Issue #4911 carries the request.

## Left for later

- Banking: the craft has no roll control in the sim, so the stick's sideways axis slides
  or turns. A real roll would be a sim change.
- Buttons cannot be re-assigned in the guide yet (axes and inverts can); the override
  shape already holds them.
- Force feedback (out of scope), WebHID (choice HW1).
