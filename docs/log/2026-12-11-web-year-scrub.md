# 2026-12-11: web-year-scrub (#4950)

Tool: Claude Code (Fable 5.2), thread "Build watch a year pass".

## What changed

Idea G9, design `docs/design/59-watch-a-year-pass.md` ("As built: the dial and the clip"),
task `docs/tasks/web-year-scrub.md`. Follows `render-season-preview` (#4949, PR #5098).
With `?flags=year-scrub` (off by default) photo mode's drawer has a "Year" row.

New folder `apps/web/src/year-scrub`:

- `model.ts`: the year as pure maths. The dial counts degrees of year past today; 24
  keyframes, one every 15 degrees; season names and the date line; auto-play speed (a year
  in 36 s); reduced-motion snapping; clip frame positions.
- `sampler.ts`: the season state of the 24 days for where the player stands, from worldgen
  (`deriveSeasonCycle`, `evalSeasonForcing`, `weatherInto`). Loaded on first use.
- `render-bridge.ts`: the page's sender and the render worker's end. The worker end owns a
  `SeasonPreview` over the ecology and weather passes; everything that arrives over the port
  is checked. Found by the worker from the `__arcwardYearScrubPort` message.
- `ui.ts`: the year row (date, slider, "Play the year", "Save the year", "Back to today")
  and the "Sit and watch the year" button. Text only, focus rings, forced-colours rules.
- `boot.ts`: the controller. Watches for photo mode opening and closing, keeps the keyframes
  fresh, runs auto-play, saves the clip.

Outside the folder: `flags/web-year-scrub.ts` (+ test) registers the flag and hands the
render worker its port; the README flags table is regenerated. No new browser storage, so no
`SAVE_SPECS` line. No render pass of its own, so no Flag Hub render-pass row.

## The rule that it is only a view

The feature sends the sim nothing and writes no storage. Real ring time, the previewed
clock of photo mode, vista hunts, journeys and laps are out of its reach by construction;
`boot.browser.test.ts` holds this with a spy on the sim channel and on `Storage.setItem`
through dial, auto-play and clip.

## Choices made (mine; change if Paul prefers)

- YS1 said "a second ring on the time dial". Photo mode has a slider in a drawer, not a
  dial, so the year is a second slider in that drawer.
- The dial starts at today and goes forward one year, instead of running from the first
  day of spring. It makes "today" an exact keyframe and the way in and out free of jumps.
- "Sit" is a button with the other play controls. It lets go of the pointer and opens photo
  mode through its own Shift+P shortcut (photo mode offers no other way in from outside).
- The sun's seasonal path on tilted orbital rings is not previewed: that needs the
  previewed clock, which in the default (free) clock mode is the world's real clock.

## Checks

- Node: `model.test.ts` 7, `render-bridge.test.ts` 7, flag test 2.
- Chromium: `boot.browser.test.ts` 8. The three the task names: leaving photo mode returns
  to the real date; reduced motion disables auto-play and the fade; scrubbed views do not
  count (the sim and storage never hear of them). Also: the row and its date, back to today,
  auto-play, the clip (360 frames, file name, dial restored), sit.
- Tried in the running game on a local dev server, headless Chromium with software WebGPU,
  `/r/amber-hollow?flags=year-scrub,photo-mode,ecology,weather,weather-precip`: the sit
  button opens the drawer with the row; the date read "Today: Midwinter, day 3 of 3", and
  "Late summer, day 2 of 3" at 200 degrees.

![The year row in photo mode](ui/2026-12-11-web-year-scrub/year-row-in-photo-mode.jpg)

## The clip: not recorded here

The task asks for a saved year clip on the pull request. I could not make one on this
machine. In the running game "Save the year" started and the read-out climbed (17%, 25%,
33%, 42%), but headless Chromium here draws and encodes video in software and the clip was
still not finished after 14 minutes, at three canvas sizes. The export is covered by the
Chromium test with a stand-in recorder (360 frames, file saved, dial restored), and it uses
the same `clip-capture` recorder as the flight clip. It needs one try on a real machine:
open the link above, press "Sit and watch the year", then "Save the year"; it should take
about 12 to 25 seconds and download `arcward-year-amber-hollow.webm`.

## What you will and will not see

The weather (rain, snow, cloud, mist) and the pollen and spore motes follow the year. The
ground, trees and water do not change, because nothing in the renderer makes them depend on
the season yet (#5103). Until that is built the year is subtle.

## Not checked

- Not seen on a real GPU or a real screen; not tried on a phone. No real clip saved (above).
- The Cloudflare preview: see the pull request.
