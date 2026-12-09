# 2026-12-09 — `perf(worldgen/volume)` WAT/WASM field & ray-slab kernels (`#7265`)

Tool / model: Antigravity (`light`)
Branch: `antigravity/perf-wasm-worldgen-volume-field-kernel` (from `origin/main` `bba366f5`)
Refs: `#736`

## Summary

Expanded `packages/worldgen/src/volume/wasm/` (`volume-kernel.wat` / `volume-kernel.wasm`) to eliminate JS hot-path overhead and per-ray heap allocations in `field.ts` and `raycast.ts`, while keeping `volume-kernel.wasm` standalone (`0` imports, `<= 4,096 B`), `atob`-free, and strictly aligned with the pure TypeScript implementation.

## Changes Made

1. **`packages/worldgen/src/volume/wasm/volume-kernel.wat` & `bytes.ts` / `volume-kernel.wasm`**
   - Locked static linear memory `(memory (export "mem") 8 8)` (`512 KiB`, `0` `memory.grow`).
   - Extracted shared `$evalTrilinCorners` helper for 8-corner quantised mask (`-128` sentinel check) and trilinear SDF blending, reused by `$colDensityAtH` and new export **`evalEditedCornerDensity`** (writes status byte at `mem[4095]`: `0` untouched, `1` blended, `2` needs foundation clamp).
   - Added **`filterAndMergeRaySlabs`**: zero-allocation AABB 3D slab clipping, insertion sort, and interval merge for up to `512` edited chunks using fixed buffers (`OUT_SDF@40960`, `IV_START@4096`, `IV_END@8192`).
   - Compiled binary size: **`3,693 bytes`** (`<= 4,096 B`), **`0` WASM imports**.
   - Left `base-kernel.*` untouched (outside `#7265` scope).

2. **`packages/worldgen/src/volume/wasm/build.ts` & `runtime.ts`**
   - `build.ts`: Added `WebAssembly.Module.imports(mod).length === 0` enforcement on `volume-kernel.wasm` while keeping existing `base-kernel` checks intact.
   - `runtime.ts`: Replaced `atob`-based base64 decoding with pure-JS `B64_LUT` decoder **`decodeVolumeWasmB64`** (works with `globalThis.atob === undefined`), exposed `MAX_RAY_SLAB_CHUNKS = 512`, typed views (`scanQU8`, `rayCs/rayCu/rayCh`, `rayIvStart/rayIvEnd`), and `evalEditedCornerDensity` / `filterAndMergeRaySlabs` exports; removed redundant hot-path `try/catch` around `evalBaseHeightWasm`.
   - Automatic pure-TS fallback remains active when `WebAssembly === undefined`.

3. **`packages/worldgen/src/volume/field.ts` & `raycast.ts`**
   - `field.ts`: Extracted shared `evalEditedCornerBlend` backed by `evalEditedCornerDensity` (preserving `-128` sentinel fallback and foundation clamp behavior) and shared across `sampleDensityAt` and `sampleVolumeInto`.
   - `raycast.ts`: Wired `raycastVolume` to `filterAndMergeRaySlabs` when `edited.length <= MAX_RAY_SLAB_CHUNKS`, eliminating per-ray `chunkRef`/`slabRange` array/object heap allocations (pure-TS fallback when `edited.length > 512` or `!volRt`), and cleaned up 4 Biome `noNonNullAssertion` warnings.
   - `ground.ts`: Already wired to `scanColumnSurface` and `sampleDensityAt`; no changes required.

4. **`packages/worldgen/src/volume/wasm/wasm.test.ts`**
   - Added dedicated unit, parity, fallback, and `@arcward/perfkit` `measureBudget` benchmark tests covering:
     - Binary size (`3,693 B <= 4,096 B`), `0` imports, static 8-page memory.
     - `globalThis.atob = undefined` decoding via `decodeVolumeWasmB64` and `WebAssembly === undefined` pure-TS fallback.
     - Exact bit-level (`0`-ULP) differential parity across `presets.{small,great}` and `cylinderPresets.{islandThree,islandThreeBanded}`, `s=0` seam wrapping, `-128` sentinel cells, `> 512` edited chunk fallback, `NaN`/`-0` edge cases, and `groundWithVolume`.
     - Rule-9 `10x` upper-bound `normalisedMs` caps (`< 30 ms` for `800x sampleDensity/Volume`, `< 80 ms` for `60x edited raycastVolume`) without relative speedup-ratio assertions.

## Measurements & Verification

Pre-log check run (`vitest run --project node src/volume/`):
- `Test Files 4 passed (4), Tests 31 passed (31)` (`guards.test.ts` 11, `src/volume/wasm.test.ts` 5, `volume.test.ts` 12, `src/volume/wasm/wasm.test.ts` 3).
- `[volume-wasm] fill34x8: ts=12.22 ms -> wasm=1.04 ms (11.75x); height100: ts=3.13 ms -> wasm=0.40 ms (7.84x); ray60: ts=3.41 ms -> wasm=3.21 ms (1.06x); col8cold: ts=0.93 ms -> wasm=0.87 ms (1.08x); rayUnt40: ts=7.12 ms -> wasm=7.26 ms (0.98x, runner=1.00)`
- `[worldgen-volume-wasm] 800x sampleDensity/Volume: WASM=2.45 ms vs TS=2.55 ms (1.04x); 60x edited raycastVolume: WASM=6.28 ms vs TS=6.94 ms (1.10x, runner=1.00)`
- Full post-log verification suite (`build.ts --check`, `biome check`, `tsc --noEmit`, `vitest run --project node src/volume/`, `node tools/check/src/cli.ts`, `@arcward/web run build`) executed cleanly before commit.
