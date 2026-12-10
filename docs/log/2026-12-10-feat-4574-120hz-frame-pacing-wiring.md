# 2026-12-10 — #4574 Step 2: Wire 120 Hz `FramePacingController` into render worker & dynamic resolution

- **Tool / Model:** Antigravity (`player-controller`, `hydrogen-l-tf-high`)
- **Branch:** `antigravity/feat-4574-120hz-frame-pacing-wiring`
- **Issue:** Closes `#4574` (`needs-gpu-check` — synthetic 120 Hz rAF trace verified; real ProMotion 120 Hz hardware display cadence requires a 120 Hz panel)

## Summary of Changes

1. **Dynamic resolution GPU budget updates (`packages/render/src/resolve/`):**
   - `packages/render/src/resolve/dynres.ts` & `dynres.test.ts`: added `DynamicResolution.setBudgetMs(budgetMs)` to update the target GPU budget (`12 ms -> 6.5 ms -> 12 ms`) cleanly while preserving collected GPU samples and clearing `#floorOverStreak` / `#floorNotified` across budget changes; added unit test verifying `setBudgetMs` downscaling, recovery, floor streak reset, and invalid-input guards.
   - `packages/render/src/resolve/pass.ts` & `pass.test.ts`: added `ResolvePass.setGpuBudgetMs(budgetMs | null)` and `ResolvePass.setOnGpuSample(cb | null)`, factoring `tierBaseGpuBudgetMs(level)` so `#dynresFor` applies any active pacing budget override on creation and restores `gpuHero` (`12 ms`) / `gpu` (`8 ms`) on `null`; added unit test.
2. **Render worker 120 Hz rAF cadence pacing (`packages/render/src/worker.ts` & `worker.test.ts`):**
   - Imported `FramePacingController` and `PACING_METRIC_EVENT` (`'render.pacing'`) from `./frame/pacing.ts` and `FRAME_BUDGET_MS` from `@arcward/core`.
   - Exported `baseGpuBudgetForQuality` and `wireResolvePacing(passes, pacing)` to connect `ResolvePass.setOnGpuSample` -> `pacing.recordGpuSample(gpuMs)` and apply `pacing.gpuBudgetMs()`.
   - Wired `FramePacingController` into `startRenderWorker`:
     - Calls `pacing.beginRaf(now)` at each `tick(t)`; skips `FrameIntervalMeter` + `Renderer.frame` on alternate rAF callbacks (`!pacingStep.draw`) when holding steady 60 fps half-rate on a `>= 120 Hz` screen, and feeds `r.stats.lastCpuMs` via `pacing.recordCpuSample(r.stats.lastCpuMs, now)` on drawn frames.
     - Emits `obs.event('render.pacing', { mode, divider, refreshMs, targetFps, gpuBudgetMs, frameTimeMs, reason })` on rate/refresh transitions and keeps `ResolvePass.setGpuBudgetMs` synchronized (`6.5 ms` at full 120 Hz, `12 ms` / `8 ms` at 60 Hz or half-rate).
     - Calls `pacing.resetRefresh()` on genuine post-boot `resize` dimension/DPR changes and updates `pacing.setTierGpuBudgetMs(...)` on `setQuality` (preserving `#4573` `interval = null` + `render.dynres` / `render.tier-heavy` telemetry).
   - Added end-to-end `startRenderWorker` + `wireResolvePacing` synthetic `120 Hz` (`8.333 ms`) -> `half` (`60 fps`) -> `headroom-recovered` (`120 fps`) -> `resize` (`60 Hz`) tests (`0` `setTimeout`s).

## Checks & Measurements

- Off-GPU checks (`origin/main` `1685f2633` / `fd3b3c732`): `biome check` (`6` `.ts` files, `0` fixes), `tsc --noEmit` (`@arcward/render` + `@arcward/web`), `vitest --project node --repeats 10` (`worker`, `dynres`, `pass`, `pacing`: `4/4` files, `47/47` tests PASS in `33.41s`), full `@arcward/render` node suite (`286/286` files, `1997/1997` tests PASS in `10.43s`), `tools/check` (`17/17` repo checks PASS).
- Full uncached `pnpm check` on merged `origin/main` (`498552ba4`) commit `ce06d35e7` (`[gpu-lock]`): **`pnpm check passed on ce06d35e7 in 55 s`** (`repo checks` `17/17`; `typecheck, lint, Node tests, and build` `7/7` in `29.4 s`: `@arcward/render:lint` `1134` files, `@arcward/web:lint` `887` files, `@arcward/render:test:node` `292/292` files `2024/2024` tests in `14.15s`, `@arcward/web:test:node` `247/247` files `1433/1433` tests in `18.00s`; `@arcward/render:test:browser` `177 passed | 1 skipped (178)` files / `524 passed | 1 skipped (525)` tests in `14.15s` [`1` pre-existing skip in `src/models/material/screenshots.browser.test.ts`]).
- Cached re-run of `pnpm check` on final log commit executed right before push.
