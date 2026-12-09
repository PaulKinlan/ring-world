# 2026-12-09 — Fix #2043: harden `packages/render/src/frame/{view,camera,capture}` float64 & readback math guards

Tool / model: `antigravity gemini-4-neon` (swarm worker `@waterfalls`)  
Issue: `#2043`  
Branch: `antigravity/fix-2043-render-frame-math-guards`

## What changed

Strictly inside `packages/render/src/frame/{view,camera,capture}.ts` and their unit tests (`{view,camera,capture}.test.ts`):

1. **`view.ts`**
   - `deltaAlong()`: guards subnormal `circumferenceM / TILE_BASE_M === 0` and wraps opposing `±1e308` tile-index or metre differences without `Infinity % period = NaN`, keeping the fast path bit-identical on normal coordinates.
   - `interpolateView()`: eliminates 1-ULP stationary drift on `u` and `h` (`prevU === curU ? curU : ...`) while preserving the `#736` extreme-span weighted blend; guards tile-carry overflow and overflowing `yaw` before `floorMod(..., 2 * Math.PI)`.
   - `updateOrigin()`: explicitly detects non-finite `origin.ts0`/`s`/`u`/`h` so a corrupted `ts0`/`s` forces rebase instead of silently evaluating `ds = 0`, and repairs non-finite `origin.epoch`.
   - `ringFraction()`: wraps `ts0` modulo `tiles` when `ts0 * TILE_BASE_M` overflows float64, guards `tsFrac + sFrac` overflow, and clamps the result strictly into `[0, 1)` (fixing IEEE 754 `(-1e-20) - Math.floor(-1e-20) === 1`).

2. **`camera.ts`**
   - `invert()`: guards reciprocal overflow (`!Number.isFinite(1 / det)` for subnormal determinants) and cofactor overflow by staging outputs in locals and verifying all 16 entries are finite before writing `out`, leaving `out` untouched on failure.
   - `applyJitter()`: sanitizes non-finite `jx`/`jy` to `0` so bad Halton/TAA offsets cannot poison projection columns.
   - `buildPrevViewProj()` & `sincSafe64()`: sanitizes non-finite `dx`/`dy`/`dz`/`curH` to `0` and checks `Number.isFinite(dTheta)` (`dx / ringRadiusM`) plus `Number.isFinite(nextTx && nextTz)` before cylindrical rotation, preventing `Math.sin(Infinity) = NaN` from poisoning reprojection matrices.

3. **`capture.ts`**
   - `computeCaptureDimensions()`: floors `limit = Math.max(1, Math.floor(Math.min(safeMaxDim, safeTexDim)))` so fractional `maxDim`/`maxTextureDim` never round above the limit, and uses ratio-first scaling `(baseDim / longest) * limit` so extreme finite base dimensions (`1e308`) do not underflow `limit / longest` to `0` (`1×1`).
   - `alignedBytesPerRow()` & `unpackReadbackRows()`: requires `src instanceof Uint8Array` and safe-integer bounds (`Number.isSafeInteger`) on `width`, `height`, `rowBytes`, `bytesPerRow`, `totalOutBytes`, and `minSrcBytes`, throwing `RangeError` on unsafe overflow.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `@arcward/render` `tsc --noEmit`: PASS
- `@arcward/render` `biome check src/frame/`: PASS
- Node `vitest run --project node src/frame/view.test.ts src/frame/camera.test.ts src/frame/capture.test.ts`: PASS
- Chromium `vitest run --project chromium-isolated src/frame/capture.browser.test.ts`: PASS
