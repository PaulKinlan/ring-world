# 2026-12-08 ui-overlay

Tool: Claude Code (Claude Opus 5.5). Task `ui-overlay`, issue #27, PR #97.

## What I did

- Built `@arcward/ui`: `mountUi(root, api)` returns a handle with `update`, an obs `sink`,
  `toggleHud`, `flush`, `destroy`. Plain HTML and CSS over the canvas; all rules under
  `.aw-ui`. Four corner areas; panels found by `import.meta.glob('./panels/*/panel.ts')`.
- Panels: `ring-picker` (class presets from the API, "New world" with
  `randomRingName`, facts: class, radius, width, day, gravity), `time` (pause, log speed
  slider 1× to 100,000× snapped to 1/2.5/5 steps, time-of-day slider shown as a 24 h
  clock), `mode` (walk/fly; sim `setMode` was in the task's consumes but had no panel),
  `share` (copies `origin + formatAddress(address)`, toast; shows the link if the
  clipboard refuses), `perf-hud` (main-thread frame graph from rAF, bars from obs
  histograms, counters, JS heap; backquote toggles; open at start in dev), `errors` (dev
  only, last 20, newest first, clear), `survey-readout` (empty slot for
  `survey-pointer`).
- The DOM is updated at most every 250 ms and only after a change; `ui.update` is
  recorded as `obs.hist('ui.update')` so the HUD shows the overlay's own cost.
- Workbench `packages/ui/workbench/` with a fake game and fake telemetry; screenshots in
  `packages/ui/workbench/screenshots/`.
- Decisions (accepted by Paul 2026-12-08, card "As proposed, names in shared contract"): `2026-12-08-ui-api.md` (the API shape, `setTimeOfDay` as a day
  fraction that `app-shell` converts with `light.timeForDayFraction`) and
  `2026-12-08-hud-metric-names.md` (which metric names the HUD draws where;
  render should emit `render.frame`, sim `sim.tick`).

## Checks

- `pnpm vitest run` in `packages/ui`: 34 tests, Node (formatting, HUD grouping, frame
  ring) and Chromium (one file per panel with a fake `UiApi`, mount, throttle, keyboard).
- Keyboard: a test tabs through the overlay and reaches every visible control; every
  control has a label or text. Focus ring is visible. Reduced motion and reduced
  transparency are respected.
- No ring class name appears in the package; tests use made-up class ids.

## Measurements

Headless Chromium (software rendering) in this cloud container, from
`mount.browser.test.ts`, each update pass including the style and layout it causes
(`offsetHeight` read after each pass), 200 passes after warm-up, all panels and the HUD
open, every state field changing:

| What | Per update pass | Per 60 fps frame (pass runs ≤ 4/s) | Budget |
| --- | --- | --- | --- |
| Whole overlay | 0.40 ms | 0.027 ms | 1 ms per frame |
| perf-hud | 0.30 ms | 0.020 ms | 0.2 ms per frame |
| time | 0.13 ms | 0.009 ms | 0.2 ms |
| errors | 0.02 ms | 0.001 ms | 0.2 ms |
| ring-picker, share, mode, survey-readout | < 0.01 ms | < 0.001 ms | 0.2 ms |

Even the frame that carries a whole pass (0.40 ms) is under the 1 ms UI budget. The HUD's
rAF sampler adds one Float32Array write per frame while it is open. Paint and compositing
of the overlay (backdrop blur) are not in these numbers; check them on the preview URL
once the walking skeleton mounts the overlay.

## Left for later

- Wiring in `app-shell` (it owns `apps/web`); the snippet is in `packages/ui/AGENTS.md`.
- Switch on in the walking skeleton behind a flag once it exists (RR5).
- HTML-in-canvas, atlas, photo mode: out of scope.

## Review round 1 (Copilot)

Five findings, all real, all fixed with tests:

- Focus boundary: the overlay now stops `keydown`, `pointerdown`, `mousedown`, `wheel` and
  `contextmenu` from its controls reaching window listeners (game input), so Space on a
  button presses it instead of jumping, and a click does not take the pointer lock.
  Key-ups still pass so held keys are released; backquote is handled inside the boundary.
  Tested with a window listener standing in for `input` (ui may not depend on `input`).
- Errors: Clear also resets the render cache, so a new error right after shows.
- Memory counters are kept 150 s (sampled every 60 s); other rows still 15 s.
- Share: when the clipboard refuses, a read-only field with the link appears, focused
  and selected, instead of a toast that could not be copied from.
- Pause: resumes at the speed the game last pushed, not only the last slider move.
