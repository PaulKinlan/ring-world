# 2026-12-08 walking-skeleton (#90)

Tool: Claude Code (Opus 5.5), thread "Build the walking skeleton". PR #137.

## What I did

- Browser test first: `apps/web/src/skeleton/skeleton.browser.test.ts`. Three modes
  (isolated; isolated with `?flags=copy-snapshots`; not isolated via
  `vitest.copy.config.ts`). Keyboard (F to fly, W forward), mouse look with real pointer
  lock (`userEvent.click`), gamepad (a fake standard pad through `navigator.getGamepads`:
  Y toggles fly, sticks move and look), and a presented frame where the browser can
  present.
- `skeleton/wire.ts` `startSkeleton`: flags, then `startApp`, then each flag's `apply`.
  `main.ts` now calls it. In dev builds it is reachable as `globalThis.__arcwardSkeleton`
  for tools.
- `skeleton/flags.ts`: `FeatureFlag { name, task, turnsOn, configure?, apply? }`, found
  with `import.meta.glob('../flags/*.ts')`; duplicate names, bad names and missing default
  exports throw. `configure` was added to the task file's `apply(app)` shape because the
  copy fallback must be chosen before boot.
- First flag: `flags/walking-skeleton.ts`, `copy-snapshots` (sets `sharedMemory: false`).
- Swapped the render and sim worker entries to `@arcward/render` and `@arcward/sim` and
  deleted their stand-ins (the stubs README asked for this when those tasks merged; these
  three app-shell files are outside the task's `owns`, called out in the PR).
- `docs/ops/skeleton.md`; `tools/bench/gpu-checks/walking-skeleton.ts`.

## Mismatches found (the point of this task)

1. **Spawn height** (#144). The stand-in sim added 1.7 m; the real sim uses the spawn as
   given, and `placeFromAddress` gives h = 0, so the eye sits on the debug grid's plane and
   the page is black until you fly up.
2. **Telemetry batches** (#145). `app.ts` sets the obs context on every `view` message
   (2/s) with exact coordinates; the network sink sends one batch per context, so one page
   made ~40 small POSTs in 25 s and the collector's limiter (burst 20, then 1 per 5 s)
   answered 429. Records are lost.
3. **Tick metric name** (#146). sim records `sim.tickMs`; core's `tickMetric('sim')` is
   `sim.tick`, which the HUD expects.
4. **Walk mode does not move** until the player controller (#122) lands; the skeleton is
   driven in fly mode. Not a bug; recorded so nobody chases it.
5. **The debug grid is off by default** (`?flags=debug-grid`), so the plain page is black
   whatever the height. Expected until sky and terrain arrive.

No contract (core) changes were needed: the messages, snapshot layouts and `WorkerScope`
fitted as they were.

## Checks and measurements

- `pnpm check` scope: web typecheck, lint, tests (isolated 6 + 28 total, copy 4 + 10 total)
  pass locally; CI `check` green on the first push. On CI the presentation check skips
  (the runners lose the device on present, as known from render-core); keyboard, pointer
  lock and gamepad all ran there.
- Preview `https://claude-project-thread-691lsr-arcward.kinlan-test.workers.dev`,
  headless Chromium (SwiftShader) through Playwright: `crossOriginIsolated === true`;
  render, sim and worldgen workers start; F + W moved the view 15 m and the mouse turned it
  28.6°; with `copy-snapshots` the same input gave the same address bar. Preview D1
  (`arcward_obs_preview`, build 27f55d5110ef): spans `boot.*` (main) and `sim.tick` (sim);
  hists `render.frame`, `render.*`, `gpu.*` (render), `sim.tickMs` (sim), `input.latency`
  and `main.loaf` (main).
- `walking-skeleton.ts --headless` locally (SwiftShader, not a performance figure),
  1920x1080: first frame 1.58 s after navigation; `render.frame` p50 0.30 ms, p95 0.64 ms;
  `gpu.frame` p50 73 ms (software); `sim.tickMs` p50 0.027 ms.

## Left for later

- The real GPU check on Paul's computer (`needs-gpu-check`).
- Gamepad on the preview was checked only through the test's fake pad.

## Second session: Paul saw a black screen (Chrome, macOS, Apple Metal 3)

His session in the preview D1 had no errors: render ran at ~120 fps (`render.frame` p50
0.16 ms) but drew nothing, because he opened the page without `?flags=debug-grid` and
there is nothing else to draw yet, and the eye was on the grid's plane anyway (#144). His
console was full of `/_/obs` 429s (#145). Fixed in this PR:

- `debug-grid` is on by default in the skeleton (`workerFlags` option on `startApp`,
  kept out of the link); `?flags=no-debug-grid` turns it off.
- Spawn at `SPAWN_EYE_M` = 1.7 m when the link has no altitude (#144).
- A hint after the first frame, and a warning if no frame arrives in 8 s.
- Telemetry: the obs context address changes at most every 10 s (`obsAddressMs`), and the
  network sink stops sending after a 429 or 503 until Retry-After (default 30 s) has
  passed, keeping the rest queued (#145). The second is in `packages/obs`, outside this
  task; done here at the coordinator's request, with a test.

## Third session: "F doesn't do anything" (Paul, Chrome, macOS)

His session (9a489f67) shows look input arriving and, at the end, the obs address jumping
from sector ba-bil at -4980 km to resher-bi at +3670 km: he was flying, very fast. The
fly toggle works; it just changes nothing you can see on an endless, identical grid until
you move, and a trackpad's two-finger scroll sends large wheel deltas, which push fly
speed (log scale, 1 m/s to 1,000 km/s) to the top quickly. Fixed by showing it: a status
line at the bottom (`skeleton/wire.ts` `statusLine`) with walk or fly, speed measured
from sim's view messages, height and place. The hint now mentions scrolling. Trackpad
wheel scaling is left to the input and sim tasks (noted on #144's sibling issues).

Review answers (Copilot): pointer lock is now required in the test (CI grants it); the
test compares canvas screenshots before and after moving where the browser can present,
so a disconnected sim-to-render snapshot fails it (checked by disconnecting
`view.listen` in render: the copy-fallback test failed); the GPU-check probe is installed
before boot through an init script, and a fatal during measurement fails the check.

## Merging main (04:22 UTC): the player controller landed (#122)

With `@arcward/sim`'s player controller, setRing places you on the ground at its own eye
height (1.65 m), and an explicit `altM` above ground now means "start flying there". So
the skeleton's 1.7 m default (`SPAWN_EYE_M`) is removed again: it would have fought the
controller. Walking now moves you; the test checks W in walk mode, and the hint and
status line say so.
