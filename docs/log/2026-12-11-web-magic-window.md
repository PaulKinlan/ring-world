# 2026-12-11: the "Look around" button, shared link option and flag (task web-magic-window, #4896)

Claude Code (Fable 5.2), thread "Build the magic window". Idea W2, design 43. Pull request
#5001 (with task `input-device-orientation`, #4895, which this depends on).

## What was built

- Flag `magic-window` (`apps/web/src/flags/web-magic-window.ts`), off by default.
- `apps/web/src/magic-window/boot.ts`: a "Look around" pill at the top left of the
  screen, outside both thumb zones. One tap makes the view follow the phone; a second tap
  gives it back to the thumb. While it is on, a round Recentre button sits next to it and
  dragging still turns the view. Loaded on demand; the main bundle only gains the link check.
- `apps/web/src/magic-window/link.ts`: `?look=window`. With it, the button arrives large
  and amber with one line of help ("Tap, then turn your phone to look around."). Nothing
  starts without the tap (choice MW1).
- Telemetry through `obs`: `magic-window.start`, `.stop` (with seconds on), `.recentre`,
  `.blocked` (denied, or no readings).

## How it decides things

- **Shown only when readings arrive.** The button appears on the first real orientation
  reading. Desktop sends none, or one event of nulls, so it never appears there. One
  exception: a touch device whose browser has a permission call gets the button up front,
  because Safari sends no readings until the player has said yes.
- **Permission.** The tap calls `DeviceOrientationEvent.requestPermission()` where it
  exists. Only `denied` is a refusal (Chrome can answer `prompt`). After the tap, if no
  reading arrives within 2 seconds the view goes back to the thumb and the button says
  "This device is not sending motion readings."; it can be tapped again.
- **Reduced motion** (the OS setting or the game's own): the invitation from
  `?look=window` is not shown and nothing pulses. The plain button is still there, and
  tapping it is the player turning it on by hand, as design 43 says.
- **`?look=window` and the saved address.** The world address already has
  `look=<heading>,<pitch>`. `window` is not a heading, so `parseAddress` ignores it, and
  the first time the page writes its address the option is gone. Checked in the real page:
  arriving at `/r/amber-hollow?...&look=window` the address bar becomes
  `...?t=0.4&look=0,8.2&...` with the flag kept and `look=window` gone.
- **No new browser storage**, so nothing to add to `SAVE_SPECS`.

## Checked

- 21 tests: 5 for the link option (node) and 16 in real Chromium for the button: absent on
  desktop; appears on readings and does nothing until tapped; follows the phone with no
  jump and stops on the second tap; drag adds and Recentre takes it out; `?look=window`
  is prominent and does not start anything; reduced motion; refused, undecided and
  throwing permission answers; no readings; clean stop; the flag is registered and off by
  default.
- The real page (`pnpm dev`, software WebGPU, Chromium with phone emulation 844 x 390,
  screen angle 90, readings dispatched by hand): arrive with
  `?flags=magic-window&look=window`, tap "Tap to start", tap "Look around", turn 25 degrees
  right and tilt 25 degrees up. The address went from `look=0,8.2` to `look=25,25.4`: the
  turn is relative to where the view was, the pitch settles on the phone's own. A thumb
  drag afterwards added to it. No page errors.
- Screenshots (the canvas is black because the software GPU had not drawn yet; the other
  pills are flags that are on by default):
  `docs/log/2026-12-11-web-magic-window/phone-landscape-invited-by-link.png` and
  `phone-landscape-following.png`.

## Not checked: needs a real phone

The definition of done asks for a try on a phone through the preview URL with a recording
or screenshots. No phone was available to this session, so that is requested on issue
#4896. What to try is written there.

## Proposed decision

`docs/decisions/2026-12-11-magic-window-look-rules.md` (proposed): relative heading and
absolute pitch, what Recentre means, and what reduced motion does. Built as proposed.

## Left unfinished

- A button in the share panel that copies a `?look=window` link. `withWindowLook(href)`
  builds the link; the share panel is in `packages/ui`, outside this task.
- With the flag on next to `ring-of-the-day`, both use the top left corner on a phone.
  Both are off by default; whichever is turned on by default first should settle it.
