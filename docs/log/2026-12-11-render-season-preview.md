# 2026-12-11: render-season-preview (#4949)

Tool: Claude Code (Fable 5.2), thread "Build watch a year pass".

## What changed

Idea G9, design `docs/design/59-watch-a-year-pass.md` (now with an "As built" section), task
`docs/tasks/render-season-preview.md`.

New folder `packages/render/src/season-preview`:

- `preview.ts`: `SeasonPreview` with `prepare(day)`, `ready(day)`, `show(dayA, dayB, mix)`,
  plus `pump()` (a 2 ms slice of keyframe work a frame), `leave()`, `invalidate()`,
  `setReducedMotion()`, `destroy()` and `stats`.
- `channel.ts`: season channels. `createSetterChannel` wraps a pass's setter so the preview
  can hold it at a keyframe and give the normal value back; `ecologySeasonChannel` and
  `weatherSeasonChannel` are the two inputs that exist; the two blend functions.
- `year.ts`: day wrapping, keyframe spacing (24 laptop, 36 hero, 12 minimum), bracketing a
  day between its two keyframes.
- `workbench.ts` and `packages/render/workbench/season-preview.html` (+ `.ts` entry): one
  view with a year dial, "Play the year", reduced motion, "Back to today", and
  `?sheet=1` for the contact sheet. The workbench year is made up; in the game the web app
  supplies each day from worldgen.

Outside the folder: the exports in `packages/render/src/index.ts`, the workbench page, its
card in `workbench/index.html` and the page count in `workbench-index.test.ts`.

## Choices made (mine, easy to change)

- A keyframe holds the state fed to the passes, not a rendered picture. It keeps the scene
  alive during a fade, costs no memory to speak of, and makes `show(d, d, 0)` exact. A
  picture cross-fade would need 7 to 30 MB a keyframe.
- The renderer does not decide what a day looks like: the caller's `sample(day)` does.
- No pass was edited. The passes have no getter for their season state, so the channel
  wraps the setter on the pass object to learn the normal value.

## What it cannot show yet

Trees, ground cover, terrain and water have no season input at all, so the ground looks the
same all year: see the contact sheet. Found issue #5103. Each such input, once it exists,
joins as one more channel.

## Checks

- 21 Node tests (`preview.test.ts` 11, `channel.test.ts` 6, `year.test.ts` 4), among them the
  two the task names: `show(d, d, 0)` gives the pass exactly today's normal state; leaving
  puts back every normal state, including one that arrived while the preview was up.
- 1 Chromium test (`workbench.browser.test.ts`) on the real sky, terrain, atmosphere, ecology
  and weather passes at 320 by 180, time standing still: `show(today, today, 0)` differs
  from the normal frame in 0 pixels; day 300 differs; after `leave()` 0 pixels differ again.
- Looked at the workbench page in headless Chromium (ANGLE Vulkan, software).

## Measurements

| What | Budget | Measured | How |
| --- | --- | --- | --- |
| Preparing one keyframe | under 150 ms, spread over frames | 0.10 ms worst, in one 2 ms slice | workbench read-out, software GPU machine, two channels |
| Slicing with a heavy channel | no slice past its budget by more than one step | 120 ms of work took 40 frames of 3 ms | Node test with a stand-in clock |
| Showing, CPU | (none stated) | 0.9 µs a call | Node test, 20,000 calls |
| Showing, GPU | under 0.3 ms hero | no pass, no buffer and no draw of its own: 0 by construction | reading the code |

## Contact sheet

Twelve days of one view, 30 days apart, workbench year (spring rain, dry summer, autumn
rain, winter snow):

![Twelve days through the year](ui/2026-12-11-render-season-preview/year-contact-sheet.jpg)

## Needs a real GPU

"The fade has no popping" is not checked on a real GPU: this machine has none. The pull
request carries `needs-gpu-check`. To check: `pnpm wb render`, open `season-preview.html`,
press "Play the year" and watch rain turn to snow around day 250.

## Also found

- #5103: nothing on the ground changes with the season.
- #5104: the ecology workbench draws no terrain and no motes (tiles preloaded before the
  device exists; camera above the 140 m mote line).

## Left for #4950

The web bridge that makes the channels in the render worker and answers `sample(day)` from
worldgen, the year ring on the photo dial, auto-play and the clip.
