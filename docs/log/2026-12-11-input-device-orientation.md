# 2026-12-11: device orientation as a look source (task input-device-orientation, #4895)

Claude Code (Fable 5.2), thread "Build the magic window". Idea W2, design 43. Pull request
#5001, which also carries task `web-magic-window` (#4896): this session has one branch.

## What was built

- `packages/input/src/orientation/quat.ts`: `orientationToQuat(alpha, beta, gamma,
  screenAngle)` turns a `deviceorientation` reading into the rotation of the *picture* in
  the world (portrait, both landscapes, upside down), plus `quatForward`, `quatUp` and
  `quatAttitude` (heading and pitch). Pure, no allocation.
- `packages/input/src/orientation/look.ts`: `createOrientationLook({ target, onLook })`
  with `start(currentYaw, currentPitch)`, `recentre(currentYaw, currentPitch)`, `stop()`.
  It reports look movement in `lookAccum` pixels, the unit every other look source uses,
  so nothing in the sim or render changes. Also `watchOrientationAvailable` (fires on the
  first real reading; desktop's event of nulls does not count).
- `InputHandle.addLook(dx, dy, timeMs?)` in `capture.ts`: the way a look source outside
  the capture adds to `lookAccum`. See "Outside the task's files" below.
- Workbench `packages/input/workbench/orientation.html` (`pnpm wb input`): horizon,
  heading ticks and a compass rose drawn from the phone's attitude, the raw reading, and
  the look the camera would get. Start, Recentre, Stop, and a smoothing switch.

## How it behaves

- Heading is relative. Only the change since `start()` is reported, so there is no jump
  on the tap and a wandering compass shows as a slow turn at worst.
- Pitch ends up absolute: hold the phone level and the horizon is level. The difference
  between the camera's pitch and the phone's at `start()` is eased away with a 300 ms time
  constant instead of being applied at once.
- Near straight up or down the look direction has no heading, so the heading there is
  read from the top of the picture, blended in between |forward.z| 0.90 and 0.995. A
  phone flat on a table is stable and still turns the view when it is spun.
- Pitch stops at the sim's `LOOK_PITCH_LIMIT_RAD`, so tilting past vertical and back does
  not leave an offset.
- Smoothing: an exponential filter on the rotation whose time constant is 80 ms while the
  phone is still and falls to 15 ms at a turn rate of 40 degrees per second and above. The
  turn rate is itself a 50 ms low-pass of the angular velocity, so hand shake (which
  averages to nothing) does not switch the filter to its fast setting. A gap of more than
  500 ms (page hidden) is not smoothed across.
- `recentre` makes the way the phone points now the heading the view had at `start()`
  and drops any pitch offset: it undoes drift and anything a drag added.

## Measurements

Taken in the unit tests with readings at 60 per second (`pnpm vitest run --project node
src/orientation` in `packages/input`, numbers printed by the tests).

| What | Budget | Measured |
| --- | --- | --- |
| Lag behind a steady turn at 45, 90 and 240 degrees per second | under 30 ms (design 43) | 8.2 ms |
| View movement from a reading that shakes over 0.4 degrees, phone still | less than the shake | 0.185 degrees |

## Checked

- 54 tests: 23 for the maths (known readings in each screen orientation give the expected
  forward and up vectors; phone flat and phone vertical are stable), 28 for the source
  (no jump on start from any heading or screen orientation, turns, wrap at 0/360, pitch
  limit, smoothing, recentre, availability), 3 for `addLook` end to end into the snapshot.
- The workbench page in headless Chromium, 390 x 844 and 844 x 390 with the screen angle
  set to 90, driven by `DeviceOrientationEvent`s dispatched by hand: readings, view
  numbers and drawing all follow. Screenshot:
  `docs/log/2026-12-11-web-magic-window/workbench-landscape.png`.

## Not checked: needs a real phone

No phone was available to this session. The maths follows the W3C definition of the
angles and the tests fix the sign conventions, but two things only a phone shows: that
real sensor noise feels steady, and that each browser reports the screen angle the way
the code expects in both landscapes. A request for a phone try is on issue #4895.
The workbench is only served by the dev server (`pnpm dev`, HTTPS), not on preview
deploys; the quickest phone check is the game itself with `?flags=magic-window`.

## Learned

- Chromium (158 here) has `DeviceOrientationEvent.requestPermission()` too, not only
  Safari. It answers from the sensor permission, and in headless Chromium the answer is
  `prompt`, which is neither granted nor denied. Callers should treat only `denied` as a
  refusal and then see whether readings arrive.
- CDP's `DeviceOrientation.setDeviceOrientationOverride` produced no events in headless
  Chromium here; dispatching `new DeviceOrientationEvent(...)` on the window works.
- At beta 90 (phone upright in portrait) gamma is a turn about the vertical, not a roll.

## Outside the task's files

The task owns `packages/input/src/orientation/**`. Three small things sit outside it, all
in the same package and all additive:

- `packages/input/src/capture.ts`: `InputHandle.addLook` (10 lines). The task says the
  source joins the pipeline "the same way touch look does", and touch look writes
  `lookAccum` inside the capture; there was no way in from outside.
- `packages/input/src/index.ts`: the exports.
- `packages/input/workbench/orientation.{html,ts}`: where the dev server finds workbenches.

## Left unfinished

Nothing in the task. The real phone try above is the open item.
