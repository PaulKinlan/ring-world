# 2026-12-09 — `worldgen/volume` store brush & chunk-key bounds guards (#1810)

**Agent:** Antigravity (Gemini 4 Neon)  
**Branch:** `antigravity/fix-1810-worldgen-volume-store-guards`  
**Issue:** #1810

## Root cause

In `packages/worldgen/src/volume/store.ts`:
1. `isBrushValid(op)` did not guard null/non-object `op`/`op.centre`, did not restrict `op.kind` to `'dig' | 'fill' | 'flatten' | 'smooth'`, had no upper bound on `op.radiusM` (allowing `radiusM = 1e6` / `1e308` to allocate huge `Float64Array(spanU * spanS)` / `Float32Array` buffers and throw `RangeError` or OOM), and did not bound `op.centre.{ts0,s,u,h}` (allowing `|u|`/`|h|` beyond `INT32_MAX * 16` to materialise chunks that later crash `packChunk()`/`encodeVolumeChunk()`, or extreme `ts0`/`s` to overflow `normaliseSU`).
2. `normaliseKey(key)` did not guard null/non-object `key`, did not check `Number.isSafeInteger(Math.trunc(key.cs))`, and did not enforce `INT32_MIN <= Math.trunc(cu/ch) <= INT32_MAX` to match `encodeVolumeChunk`'s int32 wire format.

## Fix

- Added `MAX_BRUSH_RADIUS_M = 64`, `MAX_BRUSH_COORD_M = 1_000_000_000`, `INT32_MIN = -0x8000_0000`, and `INT32_MAX = 0x7fff_ffff` in `packages/worldgen/src/volume/store.ts`.
- Hardened `isBrushValid(op)` to validate non-null objects, safe-integer/bounded coordinates, `0 < radiusM <= MAX_BRUSH_RADIUS_M`, and the closed `op.kind` union.
- Guarded `applyBrush()` against degenerate `totalVoxels <= 0` and non-finite `normaliseSU()` output, and floored `anchorVs`.
- Hardened `normaliseKey(key)` to reject null/non-object keys, unsafe-integer `cs`, out-of-int32 `cu`/`ch`, and degenerate `totalChunks`.
- Added TDD regression tests in `packages/worldgen/src/volume/guards.test.ts` (confirmed failing before patch, passing after).

## Verification

- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/worldgen exec vitest run src/volume/guards.test.ts src/volume/volume.test.ts` — 22/22 pass.
- `node tools/check/src/cli.ts`, `@arcward/worldgen` `tsc --noEmit`, and `biome check src/volume/`.
