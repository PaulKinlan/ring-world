# 2026-12-08: Fix bench runner/flash/compare and web worker bootstrap/link edge cases (#1034)

**Tool / Model:** `antigravity gemini-4-neon`  
**Issue:** `#1034` (`bug`, `found`, `size-M`)  
**Branch:** `antigravity/fix-1034-bench-workers-audit`

## What was audited
- `tools/bench/src/**` (`args.ts`, `cli.ts`, `compare.ts`, `discover.ts`, `flash.ts`, `index.ts`, `runner.ts`, `server.ts`, `summary.ts`, `surfaces.ts`, `types.ts`)
- `apps/web/src/workers/{sim,start-view,worldgen}.ts` (`apps/web/src/workers/render.ts` skipped while `#1026` was open) and their backing bootstrap/orchestration modules `apps/web/src/integration/{detmath-seed,start-view-worker,start-view-client,worldgen-link}.ts`.

## Bugs fixed
1. **`tools/bench/src/runner.ts`:**
   - Added `awaitWithTimeout` and bounded `awaitShotReady`'s `page.evaluate`, `runSceneInContext`, `runGpuCheck` captures, and `runFlashCheck`'s post-loop `await benchPromise` so an unsettled browser/worker promise rejects with a descriptive timeout error instead of hanging indefinitely.
   - Validated `sampleIntervalMs` and `durationS` in `runFlashCheck`, and clamped `standaloneScriptArgs` `--seconds=<n>` to `>= 1` only for positive finite `durationS` (eliminating `--seconds=0` / `--seconds=NaN`).
   - Moved `newPage()` inside `try/catch` / `try/finally` in `runCaptureWithVideoCleanup`, `probeWebGpuAdapter`, and `runGpuCheck` screenshots, and guarded `.close()` calls across `runBenchmarks`, `runGpuCheck`, `runFlashCheck`, `runSceneInContext`, and `probeWebGpuAdapter` so close failures never leak the Playwright context/Vite server or mask the underlying error.
2. **`tools/bench/src/flash.ts`:**
   - Fixed `evaluateRegionalFlashes` to use `Math.floor(maxFlashesPerSecond) + 1` as the integer cell threshold (so fractional limits like `2.5` are not silently bypassed).
   - Required `overLimitCells > 0` before setting `regionalFailed` (preventing `areaFraction: 0` from falsely failing safe scenes).
   - Computed `cellCount` as the maximum `cellLuminance.length` across all frames rather than only `sorted[0]`.
3. **`tools/bench/src/compare.ts`:**
   - Guarded `compareReports` `thresholdPct` against `NaN` / negative / non-finite values (defaulting to `10`), capped `pctDelta` against `Infinity` overflow on tiny positive baselines, and inferred software adapters via `isSoftwareAdapter(scene.adapter)` even if `isSoftwareAdapter` is `false` on a full `BenchRunReport` baseline.
4. **`apps/web/src/integration/detmath-seed.ts`:**
   - Guarded `seedDetmathWasmModules` with `try/catch` so startup falls back to lazy compilation instead of wedging `runStart()`.
   - Dropped duplicate `DetmathSeedMessage` payloads arriving while `loadAndStart()` is pending.
   - Checked `disposed` during synchronous replay and closed any remaining transferred `MessagePort`s.
5. **`apps/web/src/integration/start-view-client.ts`:**
   - Validated `ev.data` shape in `onMessage` before accessing `data.ok`, falling back cleanly to the sliced main-thread search instead of throwing inside the event handler and leaving `findStartPlace` hanging forever.
6. **`apps/web/src/integration/worldgen-link.ts`:**
   - Freed `waterfallsPending` / `inlandPending` slots and continued pumping when `genWaterNetwork` resolves with an unexpected `res.kind`.
   - Guarded `worldgen.overview-inland-water` completion emission with `!inlandComplete` so duplicate post-completion buffers never emit duplicate completion events.
   - Error-isolated `uploadOverview` across `applyDirtyInland`, cache-hit replay, `submitBand`, and `onPasses` via `safeUploadOverview`.

## Verification
- `node tools/check/src/cli.ts`: PASS
- `@arcward/tool-bench`: `typecheck`, `lint`, and full Vitest suite (including `src/server.test.ts`): PASS
- `@arcward/web`: `typecheck`, `lint`, Node Vitest (`detmath-seed`, `start-view`, `worldgen-link`), and `vite build`: PASS
