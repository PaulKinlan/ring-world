# 43. Magic window (idea W2)

Status: **built behind `?flags=magic-window`, not yet tried on a real phone** (pull request
#5001, logs `docs/log/2026-12-11-input-device-orientation.md` and
`docs/log/2026-12-11-web-magic-window.md`). Idea W2 of
`docs/reviews/2026-12-11-gap-audit-and-ideas.md`. Paul asked for every idea to be planned
and scheduled (`docs/decisions/2026-12-11-all-ideas-planned-and-scheduled.md`). Written by
Claude Code (Fable 5.2) on 2026-12-11. When it is built is in
`docs/plan/2026-12-11-ideas-schedule.md`.

## What the player gets

Open a shared link on a phone, tap "Look around", and the view follows the phone. Turn on the spot and the arch sweeps overhead; tilt up and you follow it to the far side of the ring. Dragging still works and adds to the turn. It is the cheapest way to feel the scale on a phone, and the natural first thing to do from a shared link.

## How it works

- The browser's device orientation events give the phone's attitude as three angles. They are turned into a rotation, corrected for portrait or landscape (`screen.orientation.angle`), and become the camera's look direction. The heading at the moment of the tap is matched to the camera's current heading, so the view does not jump.
- The events exist only on the page's main thread. They join the input stream the same way touch look does (`packages/input`), so the sim worker sees one more look source and nothing else changes.
- A light smoothing filter removes hand shake without adding lag that can be felt (target under 30 ms).
- Drag adds a heading offset on top. A "recentre" button resets it. Walking with the left thumb still works.
- Chrome on Android gives the events without a prompt on a secure page. Safari asks for permission through `DeviceOrientationEvent.requestPermission()`; the button calls it when it exists, which costs nothing.
- A shared link can ask for it: `?look=window` shows the "Look around" button prominently on arrival. It never starts without a tap.

## As built (2026-12-11)

- `packages/input/src/orientation`: `orientationToQuat`, `createOrientationLook`,
  `watchOrientationAvailable`. The source reports look movement in `lookAccum` pixels and
  the page passes it to `InputHandle.addLook`.
- Heading is relative to the tap; pitch settles onto the phone's own tilt over about a
  second, so a level phone shows the horizon. Near straight up or down the heading is read
  from the top of the picture, so a phone laid flat is stable.
- Smoothing: time constant 80 ms while still, 15 ms at 40 degrees per second and above.
  Measured lag behind a steady turn: 8.2 ms (budget 30 ms).
- Recentre: the way the phone points now becomes the heading the view had at the tap.
- The button is shown on the first real reading, or up front on a touch device whose
  browser has a permission call. Chrome has `requestPermission()` too and can answer
  `prompt`; only `denied` counts as a refusal.
- Reduced motion: no invitation from `?look=window` and nothing pulses; the plain button
  still works.
- `look=window` shares its name with the address's `look=<heading>,<pitch>`; the address
  parser ignores it and the page's first address write drops it.
- Details proposed for acceptance: `docs/decisions/2026-12-11-magic-window-look-rules.md`.

## What it builds on (checked on `main` at `4ae639e`)

- `packages/input`: the action and look-source model; touch look from the mobile slice.
- `apps/web/src/mobile`: the phone layout and thumb zones.
- Nothing in the code uses device orientation today.

## Limits and risks

- Compass drift: absolute heading is unreliable indoors. The design only uses heading relative to the tap, so drift shows as a slow turn; recentre fixes it.
- Motion comfort: off when the reduced motion setting is on unless the player turns it on by hand.
- Desktop: the button is not shown where there are no orientation events.
- This is the look-only cousin of VR (design 41). It needs none of that work and teaches what a headset view would feel like.

## Choices

Each has a default that stands unless Paul says otherwise.

| Id | Choice | Default |
| --- | --- | --- |
| MW1 | Start automatically from a shared link? | No. Always one tap |
| MW2 | Walk by tilting the phone? | No. Looking only; the thumb stick walks |

## Flag and tasks

Flag: `?flags=magic-window`. 2 tasks, one issue each.

| Task | Package | Size | Group | What |
| --- | --- | --- | --- | --- |
| `input-device-orientation` | `packages/input` | S | 1 | Device orientation as a look source |
| `web-magic-window` | `apps/web` | S | 1 | The "Look around" button, shared link option and flag |

## When

Group 1, "now": needs nothing that is not already on the default page. Tasks in an earlier group can start earlier, as the table shows.
