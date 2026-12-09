# 2026-12-09 — Fix #2108: `@arcward/light` runtime, batch, uniform & axis-ray guards

- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Issue:** `#2108`
- **Branch:** `antigravity/fix-2108-light-runtime-guards`

## What changed

Hardened all runtime, batch, uniform-packing, spectacle, and artificial axis-ray entry points in `packages/light/src/` while preserving 100% bit-exact TS/WASM parity and zero allocations on hot paths:

1. **`packages/light/src/wasm/batch.ts` (`lightAtBatchInto`)**:
   - Replaced int32-truncating `count | 0` with finite safe-integer validation (`RangeError` on fractional/unsafe integers or `2**32 + 1`, no-op on non-finite or `<= 0`).
   - Validated all 7 input/output `Float64Array` buffers upfront (`RangeError` before partial writes).
   - Added `overlapsForward` / `overlapsAnyOut` defensive copies for forward-overlapping aliased `absSArr`/`uArr` vs output views across multi-chunk (`> 2048`) batches and TS fallback.
   - Checked `light.kind === 'artificial' && light.artificial` explicitly (avoiding crashing on unknown `light.kind`), added nullish `spec`/`light` zenith fallback, and wrapped WASM batch calls in `try/catch` for clean TS fallback.
2. **`packages/light/src/wasm/runtime.ts`**:
   - Added `bindRuntimeViews()` with detached-buffer view refresh (`f64.buffer !== exports.mem.buffer`).
   - Guarded nullish `spec`/`star`/`light`/`outDir`/`outSample` and non-finite `slotAngle` (`plates.count = 1e-308`) in `squaresParams()` and all WASM bridges, and wrapped all 4 WASM calls in `try/catch` returning `false`.
3. **`packages/light/src/light.ts`, `squares.ts`, `orbital.ts`, `shader/light-mirror.ts`, `artificial/artificial.ts`**:
   - Added nullish `spec`/`spec.star`/`spec.light`/`out` guards and `default:` fallbacks across `dayLengthS`, `dayFractionAt`, `timeForDayFraction`, `duskDurationS`, `lightAtInto`, `lightUniforms`, `artificialPackUniforms`, and `sampleLightMirror`.
   - Guarded `squaresPackUniforms()` (`out[4]`, `out[6]`, `out[8] = safeF32Ratio(TWO_PI, count, 0)`) and `orbitalPackUniforms()` (`out[7]`) against float32 `Infinity` leakage on extreme `plates.count` / `angularLength` / `tiltRad`.
   - Guarded `seedHash32()` against non-`bigint` runtime seeds (`typeof seed === 'bigint' ? seed : 0n`).
4. **`packages/light/src/spectacle.ts`**:
   - Added `default:` fallback in `spectacleLabel()`, nullish `spec`/`star`/`light` guards, and finite `slotAngle` guard (`plates.count = 1e-308`) in `spectacleOnsetFraction()`.
5. **`packages/light/src/artificial/inspect.ts`**:
   - Added overflow-safe `dhypot(dir[0], dhypot(dir[1], dir[2]))` normalization fallback for `maxDir > 1e100` (`[0, 0, 1e200]`, `[1e200, 0, 1e200]`) in `inspectArtificialAxisRay()`.
   - Guarded nullish `spec`/`art`/`origin`/`dir`, non-bigint `spec.seed`, and non-finite `rc`/`uOverR`/`b`/`dSpine`/`tNear`/`distanceM`/`offAxisM`.
6. **Tests (`light.test.ts`, `spectacle.test.ts`, `artificial/inspect.test.ts`, `wasm/wasm.test.ts`)**:
   - Added deterministic regression coverage for every guard and verified 100% bit-exact WASM/TS parity across >2,048 multi-chunk aliased batches.

## Verification

- `node tools/check/src/cli.ts`: PASS (layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports)
- `pnpm --filter @arcward/light typecheck`: PASS (`tsc --noEmit -p tsconfig.json`)
- `pnpm --filter @arcward/light exec biome check src/`: PASS (`24` files, `0` issues)
- `pnpm --filter @arcward/light test`: PASS (`7/7` files, `43/43` tests — bit-exact WASM/TS parity across >2,048 multi-chunk & aliased batches; `lightAtInto + lightUniforms: 0.470 us/call`, `batch1024 squares: 0.1750 ms` vs `0.5122 ms` [`2.93x`], `track-sun batch: 0.1168 ms` vs `0.6953 ms` [`5.95x`])
