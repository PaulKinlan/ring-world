# 2026-12-10 — #4573: Emit `render.dynres` / `render.tier-heavy` at floor and speed up laptop/low-tier downshift

- **Tool / Model:** Antigravity (`player-controller`, `hydrogen-l-tf-high`)
- **Branch:** `antigravity/feat-4573-dynres-floor-and-laptop-downshift`
- **Issue:** Closes `#4573`

## Summary of Changes

1. **Dynamic resolution step & floor telemetry (`render.dynres`, `render.tier-heavy`):**
   - `packages/render/src/resolve/dynres.ts`: exported `DynResStepInfo`, `DynResFloorInfo`, and `DEFAULT_FLOOR_STREAK_TO_NOTIFY = 2`; added `tier`, `floorStreakToNotify`, `onStep`, and `onFloorOverBudget` options plus `atFloor` / `floorOverBudgetStreak` getters; reset `this.#sinceStep = 0` when at floor (`this.#index === 0`) and over budget so consecutive floor checks space by `intervalFrames` (~1 s at 30 frames/30 fps).
   - `packages/render/src/resolve/dynres.test.ts`: added unit tests for `onStep`, spaced floor streaks, recovery re-arming, `reset()`, `floorStreakToNotify` bounds, frame-interval fallback, and isolated callback error handling.
   - `packages/render/src/resolve/pass.ts`: exported `RENDER_DYNRES_EVENT = 'render.dynres'` and `RENDER_TIER_HEAVY_EVENT = 'render.tier-heavy'`, added `setOnTierHeavy(cb)` on `ResolvePass`, and wired `onStep` / `onFloorOverBudget` inside `#dynresFor` to emit bounded `obs.event` records.
   - `packages/render/src/worker.ts` & `packages/render/src/worker.test.ts`: exported `wireResolveTierTelemetry(passes, onHeavy)` and wired it in `onPasses` to call `flushObs()` immediately on `render.tier-heavy`, plus reset `interval = null` on `setQuality`; added `MessageChannel` test verifying immediate flush of `render.dynres` + `render.tier-heavy` events.
   - *(Note on `gpu.frame`: per `#4573`'s `packages/core` rule and `@audit-sim` review `#10772`, emitting a `gpu.frame` histogram requires a `contract` update to `packages/core/src/metric-names.ts` (`classifyMetric`) and the 4 `gpu.*` pass consumers so `'frame'` is not summed as a pass into `gpuSumP50Ms`; `GpuTimer` was therefore left untouched here and whole-frame histogram naming stays deferred to a dedicated `contract` PR.)*
2. **Web quality signal parsing, faster lighter-graphics offer, and low-tier desktop governor:**
   - `apps/web/src/quality.ts` & `apps/web/src/quality.test.ts`: exported `RENDER_DYNRES_EVENT`, `RENDER_TIER_HEAVY_EVENT`, `TierHeavySignal`, `parseTierHeavyRecord`, and `shouldEngageLowTierGovernor`, with unit tests covering own-property, thread, finite-number, and prototype-pollution guards.
   - `apps/web/src/perf-offer/offer.ts` & `apps/web/src/perf-offer/offer.browser.test.ts`: wired `parseTierHeavyRecord(r)` for `'hero'` while quality is `'high'` so `render.tier-heavy` triggers the lighter-graphics offer card without waiting ~25 s for `render.interval` windows (keeping `render.interval` fallback and `?q=high` opt-out intact); added browser test.
   - `apps/web/src/mobile/quality/tier.ts`, `apps/web/src/flags/mobile-quality-tier.ts`, & `apps/web/src/mobile/quality/tier.browser.test.ts`: preserved `configureTier === undefined` on desktop while adding `applyLowTierDesktopGovernor(app, boot, env)` wired via `flags/mobile-quality-tier.ts` `apply(app)`, engaging `ResolutionGovernor` once `app.quality === 'low'` and `render.tier-heavy` satisfies `shouldEngageLowTierGovernor`, and cleanly restoring `boot.dpr`, resetting the governor, and emitting `resize` at `'high'` DPR when switching back `'low' -> 'high'`; added browser test.

## Checks & Measurements

- Merged latest `origin/main` (`0b540734b`):
  - Full uncached `pnpm check` on `b17979c31` (`[gpu-lock]`): **`pnpm check passed on b17979c31 in 80 s`** (`repo checks` `17/17` in `2.8 s`; `typecheck, lint, Node tests, and build` `7/7` in `28.0 s`: `@arcward/render:test:node` `286/286` files `1994/1994` tests in `24.69s`, `@arcward/web:test:node` `245/245` files `1426/1426` tests in `24.83s`; `browser tests` `2/2` in `47.9 s`: `@arcward/render:test:browser` `176 passed | 1 skipped (177)` files / `522 passed | 1 skipped (523)` tests in `18.89s` [1 pre-existing skip in `screenshots.browser.test.ts`], `@arcward/web:test:browser` `chromium-isolated` `90/90` files `238/238` tests in `16.47s` + `vitest.copy.config.ts` `22 passed | 1 skipped (23)` files `71 passed | 2 skipped (73)` tests in `9.60s`).
  - Cached re-run of `pnpm check` on the final log commit recorded below before pushing.
