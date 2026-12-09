# Log: Speed up `apps/web/src/skeleton/skeleton.browser.test.ts` (#2075)

- **Date:** 2026-12-09
- **Tool / Model:** `antigravity gemini-flash-next` (`ui-craft`)
- **Task / Issue:** [#2075](https://github.com/PaulKinlan/ring-world/issues/2075) (`Refs #2048, #2059`)
- **Branch / PR:** `antigravity/perf-web-skeleton-browser-test`

## Root causes of CI slowness (`35.18s` in Retrospective v3 `#2059` / `32.80s` local copy baseline)

1. **`defaults > draws the debug grid only when asked, and keeps the defaults out of the link` (`5083ms` copy / `981ms` isolated baseline):** did not pass `workers: makeNoopWorker`, so both flag-resolution boots spawned 6 real browser workers (`render`, `sim`, 4 worldgen) and compiled real WebGPU shaders just to check `sk.app.flags` and URL sync.
2. **`defaults > has every default feature switched on with working no-<flag> / -<flag> opt-outs and render-hifi umbrella` (`7716ms` copy / `3931ms` isolated baseline):** ran 29 consecutive `startSkeleton` flag-resolution boots with default `allFlags()` (mounting/unmounting ~25 DOM/MessageChannel/audio/UI flags and leaving all `<canvas>`/`<div>` nodes attached across iterations) and default `genWorkers` + WebGPU adapter probe (`navigator.gpu?.requestAdapter()`), even though only `atmo-hifi.configure` modifies `boot.workerFlags` and every assertion checks `sk.app.started` and `sk.app.flags`.
3. **`defaults > leaves out its hint and status line with hud: false` (`3876ms` copy / `3629ms` isolated baseline):** slept blindly for `await sleep(3000)` after `sk.applied` instead of synchronizing on sim worker readiness (`sim.on('view')`) plus a bounded first-frame wait (`Promise.race([sk.app.firstFrame, sleep(250)])`).
4. **`modes` `boot()` & `keyboard and mouse` (`7863ms` copy / `5059ms + 4638ms` isolated baseline):** booted 4 worldgen workers at `'high'` quality per test, probed `canPresent()` sequentially in every test instead of caching once per worker and overlapping with boot, held fixed `600ms` + `nextView(500ms)` sleeps twice for walking/flying movement, and waited `200ms` unconditionally before taking the moved screenshot.

## What we changed

Scoped strictly to `apps/web/src/skeleton/skeleton.browser.test.ts` (preserving 100% of assertions and contracts, with zero edits to `apps/web/src/`, `packages/core`, or `pnpm-lock.yaml`):

- Shared hoisted `makeNoopWorker()` across all flag-only tests in `defaults`, paired with `hasWebGPU: true` and `genWorkers: 1`.
- In `defaults > opt-outs & umbrella`, mapped `allFlags()` descriptors to `optOutFlags` preserving metadata and `atmo-hifi.configure` (while `defaults > debug grid` still runs full `allFlags()` `configure` + `apply` end-to-end) and removed per-iteration `<canvas>` / `<div>` nodes on teardown.
- Replaced `hud: false`'s `sleep(3000)` with `quality: 'low'`, `genWorkers: 1`, `until(() => sawView, ...)` on `sk.app.sim.on('view')`, and `Promise.race([sk.app.firstFrame, sleep(250)])`.
- In `boot()` (`modes`), set `quality: 'low'`, `genWorkers: 1`; memoized `canPresent()` once per worker run and started probing in parallel with `sk.app.started`; replaced fixed `600ms + nextView()` walk/fly sleeps with reactive `until()` on `walk`/`fly` displacement while holding `KeyW` (released in `finally`); shortened pre-screenshot delay to `50ms` with a `150ms` fallback retry only when the first capture matches `before`.

## Measurements (MacBook Pro, Apple Metal 3, `--headless` Chromium)

Commands:

- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/skeleton/skeleton.browser.test.ts`
- `pnpm --filter @arcward/web exec vitest run --config vitest.copy.config.ts src/skeleton/skeleton.browser.test.ts`

### Before (baseline on `48d0ebb3`)

- **`chromium-isolated` (`13/13` passed, file `20842ms`, total Duration `24.38s`):**
  - `shared memory` keyboard/mouse: `5059ms`, gamepad: `1925ms`
  - `copy fallback by flag` keyboard/mouse: `4638ms`, gamepad: `1959ms`
  - `defaults > debug grid`: `981ms`
  - `defaults > 26 opt-outs & render-hifi`: `3931ms`
  - `defaults > hud: false`: `3629ms`
- **`vitest.copy.config.ts` / `chromium` (`11/11` passed, file `31291ms`, total Duration `32.80s`):**
  - `copy fallback, page not isolated` keyboard/mouse: `7863ms`, gamepad: `2736ms`
  - `defaults > debug grid`: `5083ms`
  - `defaults > 26 opt-outs & render-hifi`: `7716ms`
  - `defaults > hud: false`: `3876ms`
- **Combined baseline Duration:** `57.18s`

### After (final commit on `antigravity/perf-web-skeleton-browser-test`)

- **`chromium-isolated` (`13/13` passed, file `13887ms`, total Duration `15.55s` — `-36.2%`):**
  - `shared memory` keyboard/mouse: `3158ms`, gamepad: `1758ms`
  - `copy fallback by flag` keyboard/mouse: `2875ms`, gamepad: `1737ms`
  - `defaults > 26 opt-outs & render-hifi`: `3384ms`
  - `defaults > hud: false`: `716ms`
- **`vitest.copy.config.ts` / `chromium` (`11/11` passed, file `8980ms`, total Duration `10.32s` — `-68.5%`, `3.18x` faster):**
  - `copy fallback, page not isolated` keyboard/mouse: `2938ms`, gamepad: `1732ms`
  - `defaults > 26 opt-outs & render-hifi`: `3347ms`
  - `defaults > hud: false`: `711ms`
- **Combined final Duration:** `25.87s` (`2.21x` faster than `57.18s` baseline)

## Verification

- `pnpm biome check apps/web/src/skeleton/skeleton.browser.test.ts` — PASS (`Checked 1 file`)
- `pnpm --filter @arcward/web lint` — PASS (`Checked 359 files`)
- `pnpm --filter @arcward/web typecheck` — PASS (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`)
- `pnpm --filter @arcward/web exec vitest run --project node` — PASS (`111` test files, `499` tests)
- `pnpm --filter @arcward/web build` — PASS (`built in 1.34s`)
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/skeleton/skeleton.browser.test.ts` — PASS (`13/13`, `15.55s`)
- `pnpm --filter @arcward/web exec vitest run --config vitest.copy.config.ts src/skeleton/skeleton.browser.test.ts` — PASS (`11/11`, `10.32s`)
