# 2026-12-08 — Fix #679 (`packages/worldgen/src/worker.ts` and `packages/worldgen/src/ecology/**` guards)

**Agent:** `[antigravity gemini-4-neon]` (swarm worker `@terrain-fix`)
**Issue:** #679 (`bug`, `found`, `size-S`)
**Branch:** `antigravity/fix-679-worldgen-worker-ecology-guards`

## Summary

Fixed lifecycle leaks, mid-step torn encoding, non-finite `NaN` propagation, and uint32 wraparound bugs found during proactive audit of `packages/worldgen/src/worker.ts` and `packages/worldgen/src/ecology/**`:

1. **`packages/worldgen/src/worker.ts`**
   - Tracks `listenersAttached` and removes `'error'` / `'unhandledrejection'` listeners from `scope` in `stop()`.
   - Clears `contexts`, `ringOrder`, and `current = null` in `stop()`, and wraps `obsPort.postMessage` / `obsPort.close` in `try/catch` so closed/detached ports cannot throw.
   - Validates incoming job payloads (`job && typeof job === 'object' && typeof job.kind === 'string' && typeof job.ringKey === 'string'`) and `setRing` `spec` objects before dispatch.
2. **`packages/worldgen/src/ecology/codec.ts`**
   - `encodeEcologyState`: rejects `grid.inStep === true` (matching `decodeEcologyStateInto`, `applyCellDelta`, and `setCellDamage`) so half-stepped in-place `damageQ16` + unswapped `current` cannot be serialised.
   - `decodeEcologyStateInto`: validates `bytes instanceof Uint8Array` (`TypeError`).
3. **`packages/worldgen/src/ecology/grid.ts`**
   - `sampleEcologyInto`: rejects non-finite `sNorm` / `uNorm` with `RangeError` instead of filling `out` with `NaN`.
   - `stepEcologyCols` & `scaleQ16`: validates `growthScaleQ16`, `intakeScaleQ16`, `mortalityScaleQ16`, `migrationScaleQ16`, `damageRecoveryQ16`, and `seasonForcingOverride` BEFORE setting `grid.inStep = true` (throwing `RangeError` on negative/non-finite values and clamping finite scales to `[0, 131_072]` / `[0, ECOLOGY_Q_MAX]` so `Math.imul(...) >>> 0` never wraps negative scales to `65_535` or overflows uint32).
4. **`packages/worldgen/src/ecology/season.ts`**
   - `evalSeasonForcing`: guards non-finite `stepIndex`, `stepGameS`, `periodGameS`, `phaseOffsetQ16`, and cycle amplitudes so `out` fields remain finite without changing valid outputs.
5. **`packages/worldgen/src/ecology/layout.ts`**
   - `computeEcologyLayout`: requires `Number.isSafeInteger(maxCells)` and avoids `maxCells * widthM` overflow into `dsqrt(Infinity) = NaN` on extreme dimensions while remaining bit-identical on normal dimensions.
6. **Tests**
   - Added `packages/worldgen/src/worker.test.ts` covering `stop()` cleanup, closed `obsPort`, LRU eviction (`MAX_CACHED_RINGS = 2`), and malformed job payloads.
   - Added regression test in `packages/worldgen/src/ecology/ecology.test.ts` covering all ecology fixes; locked golden checksums (`dc5652d1`, `8943166d`) remain bit-identical.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/worldgen run typecheck`: PASS (`tsc --noEmit`)
- `pnpm --filter @arcward/worldgen run lint`: PASS (`biome check`, 133 files, 0 issues)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/worker.test.ts src/ecology/ecology.test.ts`: **2/2** files, **13/13** tests PASS (goldens `dc5652d1` & `8943166d` bit-identical; full-ring step `median=75.6 ms`, `p95=79.6 ms` << `200 ms` budget)
