# 2026-12-10 — #4573: Record `gpu.frame`, emit `render.dynres` / `render.tier-heavy` at floor, and speed up laptop/low-tier downshift

- **Tool / Model:** Antigravity (`player-controller`, `hydrogen-l-tf-high`)
- **Branch:** `antigravity/feat-4573-dynres-floor-and-laptop-downshift`
- **Issue:** Closes `#4573`

## Summary of Changes

1. **Whole-frame GPU histogram (`gpu.frame`):**
   - `packages/render/src/device/gpu-timer.ts`: exported `GPU_FRAME_METRIC = 'gpu.frame'` and added `safeFrameHist()` / `#frameHist` lazily recording `frameTotalMs` in `GpuTimer.#read(rb)` alongside `onFrameTotal` (and cleared in `destroy()`). Leaves `gpuPassMetric('frame')` in `packages/core` untouched.
   - `packages/render/src/device/gpu-timer.test.ts`: updated the `#389` test to verify `gpu.frame` histogram recording (`count: 1`, `max`).
2. **Dynamic resolution step & floor telemetry (`render.dynres`, `render.tier-heavy`):**
   - `packages/render/src/resolve/dynres.ts`: exported `DynResStepInfo`, `DynResFloorInfo`, and `DEFAULT_FLOOR_STREAK_TO_NOTIFY = 2`; added `tier`, `floorStreakToNotify`, `onStep`, and `onFloorOverBudget` options plus `atFloor` / `floorOverBudgetStreak` getters; reset `this.#sinceStep = 0` when at floor (`this.#index === 0`) and over budget so consecutive floor checks space by `intervalFrames` (~1 s at 30 frames/30 fps).
   - `packages/render/src/resolve/dynres.test.ts`: added unit tests for `onStep`, spaced floor streaks, recovery re-arming, `reset()`, `floorStreakToNotify` bounds, frame-interval fallback, and isolated callback error handling.
   - `packages/render/src/resolve/pass.ts`: exported `RENDER_DYNRES_EVENT = 'render.dynres'` and `RENDER_TIER_HEAVY_EVENT = 'render.tier-heavy'`, added `setOnTierHeavy(cb)` on `ResolvePass`, and wired `onStep` / `onFloorOverBudget` inside `#dynresFor` to emit bounded `obs.event` records.
   - `packages/render/src/worker.ts` & `packages/render/src/worker.test.ts`: exported `wireResolveTierTelemetry(passes, onHeavy)` and wired it in `onPasses` to call `flushObs()` immediately on `render.tier-heavy`, plus reset `interval = null` on `setQuality`; added `MessageChannel` test verifying immediate flush of `render.dynres` + `render.tier-heavy` events.
3. **Web quality signal parsing, faster lighter-graphics offer, and low-tier desktop governor:**
   - `apps/web/src/quality.ts` & `apps/web/src/quality.test.ts`: exported `GPU_FRAME_METRIC`, `RENDER_DYNRES_EVENT`, `RENDER_TIER_HEAVY_EVENT`, `TierHeavySignal`, `parseTierHeavyRecord`, and `shouldEngageLowTierGovernor`, with unit tests covering own-property, thread, finite-number, and prototype-pollution guards.
   - `apps/web/src/perf-offer/offer.ts` & `apps/web/src/perf-offer/offer.browser.test.ts`: wired `parseTierHeavyRecord(r)` for `'hero'` while quality is `'high'` so `render.tier-heavy` triggers the lighter-graphics offer card without waiting ~25 s for `render.interval` windows (keeping `render.interval` fallback and `?q=high` opt-out intact); added browser test.
   - `apps/web/src/mobile/quality/tier.ts`, `apps/web/src/flags/mobile-quality-tier.ts`, & `apps/web/src/mobile/quality/tier.browser.test.ts`: preserved `configureTier === undefined` on desktop while adding `applyLowTierDesktopGovernor(app, boot, env)` wired via `flags/mobile-quality-tier.ts` `apply(app)`, engaging `ResolutionGovernor` once `app.quality === 'low'` and `render.tier-heavy` satisfies `shouldEngageLowTierGovernor`; added browser test.

## Checks & Measurements

- Off-GPU baseline (`biome check`, `tsc --noEmit`, `@arcward/render` node tests `--repeats 10` (`4/4` files, `48/48` tests), `@arcward/web` `quality.test.ts` `--repeats 10` (`18/18` tests), `tools/check`, `@arcward/tool-check` (`72/72` tests), `@arcward/web` Vite build): passed.
- `pnpm check` (under `[gpu-lock]`): pending merge with latest `origin/main` and Mac GPU turn.
