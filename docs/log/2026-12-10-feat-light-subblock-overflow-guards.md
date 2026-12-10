# 2026-12-10 — `@arcward/light` Malformed Sub-Block, Flicker `timeS` Overflow & Spectacle/Inspect Hardening (PR `#138`)

- **Tool / model:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
- **Branch:** `antigravity/feat-light-subblock-overflow-guards`
- **Owned files touched:**
  - `packages/light/src/sanitize.ts`
  - `packages/light/src/light.ts`
  - `packages/light/src/artificial/artificial.ts`
  - `packages/light/src/artificial/inspect.ts`
  - `packages/light/src/spectacle.ts`
  - `packages/light/src/wasm/batch.ts`
  - `packages/light/src/light.test.ts`
  - `packages/light/src/spectacle.test.ts`
  - `docs/log/2026-12-10-feat-light-subblock-overflow-guards.md`

## What changed & bugs fixed

1. **`packages/light/src/light.ts` & `packages/light/src/wasm/batch.ts`:**
   - Guarded `isPlainRecord(spec)`, `isPlainRecord(spec.light)`, and each scheme sub-block (`plates`, `orbit`, `artificial`) across all 6 entry points (`dayLengthS`, `dayFractionAt`, `timeForDayFraction`, `duskDurationS`, `lightAtInto`, `lightUniforms`) and `lightAtBatchInto` so null/missing/array sub-blocks fall back cleanly instead of throwing `TypeError`.
   - Hardened `lightAtInto` (`out` plain object with `Array.isArray(out.sunDirLocal) && length >= 3`) and `lightUniforms` (`out.fill` + length validation).
2. **`packages/light/src/artificial/artificial.ts` & `packages/light/src/artificial/inspect.ts`:**
   - **Fixed `artificialFlickerInto` `timeS = 1e308` -> `NaN` overflow:** Guarded `rawTimeS * 1.25` finiteness before computing `Math.floor(scaled)` so `Infinity - Infinity` never produces `NaN` in `globalFlicker` (keeping all normal `timeS` bit-exact with WASM).
   - Validated plain-object `out`/`masks` in `artificialSegmentMasksInto`, `artificialFlickerInto`, and `applyRepairedSegmentsMask`, and rejected array `spec`/`art`/`origin` in `artificialSegmentDiagnostic` and `inspectArtificialAxisRay`.
3. **`packages/light/src/spectacle.ts` & `packages/light/src/sanitize.ts`:**
   - Guarded `baseTime + waitS` overflow (`Number.MAX_VALUE`), invalid runtime `kind` fallback to `SPECTACLE_KINDS`, and array `spec`/`light`/`plates`/`orbit`/`artificial` sub-blocks in `spectacle.ts`.
   - Exported `isPlainRecord()` in `sanitize.ts` and guarded `writeLocalSunDir()` against non-finite `vx`/`vz` and `-0` in `out[2]`.
4. **Tests (`packages/light/src/light.test.ts`, `packages/light/src/spectacle.test.ts`):**
   - Added regression tests for null/array light sub-blocks across all 6 entry points + `lightAtBatchInto`, `artificialFlickerAt(42n, 1e308, 0.4)` finiteness, `writeLocalSunDir` `NaN`/`-0`, `nextSpectacle` `Number.MAX_VALUE`/invalid-`kind`/array sub-blocks, and `applyRepairedSegmentsMask`/`inspectArtificialAxisRay` guards.

## Verification

- `pnpm exec biome check packages/light/src/`: **0 issues**
- `pnpm exec tsc -p packages/light/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- FULL `@arcward/light` Vitest (`pnpm --filter @arcward/light exec vitest run`): **8/8 files, 48/48 PASS** (incl. WASM bit-exact parity `3.48x`–`7.29x` & `lightAtInto + lightUniforms: 0.518 us/call`)
