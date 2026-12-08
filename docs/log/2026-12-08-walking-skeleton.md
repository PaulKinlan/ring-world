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
