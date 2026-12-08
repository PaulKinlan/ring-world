# 2026-12-08 — Fix #673: Web phone-bench timer/orphan leaks, worker bootstrap port cleanup, and non-finite bench/worldgen-link guards

**Tool / model:** Antigravity (`gemini-4-neon`)
**Issue:** #673 (`found`, `bug`, `size-S`)
**Branch:** `antigravity/fix-673-web-workers-bench-guards`

## Summary of fixes

Proactive audit of `apps/web/src/{workers/**,stubs/**,integration/**,bench/**}` (100% disjoint from all open PRs):

1. **`apps/web/src/bench/phone/run.ts` (`attachPhoneProbe`):**
   - Cleared the 15 s `firstFrame` timeout timer cleanly when `app.firstFrame` settles, guarded `app.firstFrame` rejections inside `try / finally` so `windows = null` always runs, and stopped any active `runBench` handle (and pending `firstFrame` wait) inside `stop()`.
2. **`apps/web/src/integration/detmath-seed.ts` (`bootstrapSeededWorker`):**
   - Closed buffered transferred `MessagePort`s via `closeBufferedPorts()` on startup failure or early disposal before `loadAndStart()` settles.
3. **`apps/web/src/integration/worldgen-link.ts` (`linkWorldgen`):**
   - Called `cancelOverview(); requested = null;` on repeated `onInit` so prior timers and jobs are cancelled before replacing the `JobPool`, and isolated throwing `uploadOverview()` consumers so `finishBand()` always completes.
4. **`apps/web/src/bench/{collect,harness,scenes}.ts`:**
   - Ignored non-finite `hist`, `span`, `count`, and negative/non-finite `firstFrame` values in `BenchCollector`; guarded `targetDurationS` in `scaleKeyframes`; and sanitized `firstFrameTimeoutMs`, `pathSlackMs`, `scene.durationS`, and `settleMs` in `runBench`.
5. **`apps/web/src/bench/phone/summary.ts`:**
   - Guarded non-finite/`<= 0` `durationS` in `phoneScene`, non-finite/backward-clock windows in `windowsInRun`, non-finite quantiles/counts in `shareOver` and `summariseIntervals`, and non-finite `fps`/`avgFps` in `honestFps`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `biome check` (23 files): 0 issues
- `tsc --noEmit -p apps/web/tsconfig.json`: PASS
- `@arcward/web` Node tests (`detmath-seed`, `worldgen-link`, `bench`, `bench/phone/summary`, `bench/phone/locks`): **5/5** files, **52/52** tests PASS
- `@arcward/web` Chromium bench tests (`bench/bench.browser.test.ts`, `bench/phone/phone.browser.test.ts`): **2/2** files, **3/3** tests PASS (`3.39 s`).

## Left unfinished

None.
