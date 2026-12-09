# 2026-12-08 — `perf-1096-worldgen-terrain-wasm` (`packages/worldgen/src/terrain/wasm/**`)

**Agent:** `[antigravity gemini-4-neon-xhigh]`
**Closes:** `#1096`

## Summary

Implemented a hand-written WebAssembly Text (`.wat` -> `.wasm`) kernel accelerating `@arcward/worldgen` terrain tile generation (`generateTile`) while preserving 0-ULP bit-exact parity with the pure-TypeScript reference path and existing golden fingerprints.

## Files Changed

- `packages/worldgen/src/terrain/wasm/terrain-kernel.wat` — hand-written WAT kernel compiled via `wat2wasm` (wabt 1.0.42) to **`3,908 bytes`** (`<= 4,096 B` synchronous main-thread/worker compilation cap):
  - **Separable per-octave noise (`$accumOctaves`):** hoists column `wrapPos`/floor/quintic fade/`hashLane` (67× per octave instead of 4,489×) and row floor/quintic fade (67× per octave), plus register-caches cell gradients across contiguous same-cell column spans (~95% hit rate on octaves 0..6 at L0). Uses `i32.wrap_i64(i64.trunc_f64_s(...))` so great-ring high-octave coordinates (`> 2^31`) match JS `fx | 0` without trapping.
  - **Layer 2 province cell cache (`$evalProvinceBlend`):** caches the 9 Voronoi site coordinates and picked styles across identical `(floor(xP), floor(yP))` cells (~4,488× fewer province hashes per tile) with exact mixed-border & terraced province handling importing `@arcward/detmath`'s raw `dsin` Wasm export directly (`env.dsin`, zero JS trampoline).
  - **Single-pass 65×65 central-difference material classification (`classifyTileMaterials`):** computes central-difference slopes with `f64.sqrt` and classifies materials bit-for-bit identically to `classifyMaterialAtSnowLine` (skipping `MAT_WATER_SURF` copy on dry tiles).
- `packages/worldgen/src/terrain/wasm/terrain-kernel.wasm` — compiled binary (`3,908 B`, `WebAssembly.validate` PASS).
- `packages/worldgen/src/terrain/wasm/build.ts` — reproducible `wat2wasm` compiler with `--check` parity verifier and `<= 4,096 B` cap enforcement.
- `packages/worldgen/src/terrain/wasm/bytes.ts` — generated base64 embedding for synchronous bundle-free loading across browser main thread, Web Workers, and Node.
- `packages/worldgen/src/terrain/wasm/runtime.ts` — zero-alloc steady-state typed-array views over linear memory, per-`ringKey` table cache, and clean `try/catch` fallback returning `null` in environments without dynamic Wasm compilation (e.g. Cloudflare Workers `workerd`).
- `packages/worldgen/src/terrain/tile.ts` — wires `generateTile` through `fillTileBaseHeightsWasm` + `classifyTileMaterialsWasm` with automatic fallback to the untouched pure-TS reference path (`generateTileTs`, internal export for parity/benchmark testing).
- `packages/worldgen/src/terrain/wasm.test.ts` — validates sync Wasm size/compile, bit-for-bit (`Int32Array` bit-pattern) parity against `generateTileTs` across all 5 ring presets (`great`, `orbital`, `small`, `tuned`, `bishop`), LODs 0/1/3/6/9/12, `ts = 0` / negative seam wraps, rim walls, terraced interiors, mixed terraced/non-terraced borders, and `condition: 'wrecked'` foundation bands, plus `@arcward/perfkit` `measureBudget` speedup verification.

## Measurements

### Node (`vitest --project node src/terrain/wasm.test.ts`, `@arcward/perfkit` `measureBudget`, 6 warm L0 tiles/preset, `budget = 4 ms`)

| Preset | Pure TS (`generateTileTs`) | WAT/WASM (`generateTile`) | Speedup |
| --- | ---: | ---: | ---: |
| `great` (L0) | `14.255 ms/tile` | **`0.893 ms/tile`** (`0.893 ms` norm) | **`15.97x`** |
| `orbital` (L0) | `15.072 ms/tile` | **`1.749 ms/tile`** (`1.749 ms` norm) | **`8.62x`** |
| `small` (L0) | `13.969 ms/tile` | **`0.832 ms/tile`** (`0.832 ms` norm) | **`16.80x`** |
| `tuned` (L0) | `17.074 ms/tile` | **`3.589 ms/tile`** (`3.589 ms` norm) | **`4.76x`** |

(`seam.test.ts` total wall-clock dropped from `13,029 ms` to `5,858 ms`; `golden.test.ts` from `4,228 ms` to `2,895 ms`.)

### Headless Chromium (`vitest --project chromium-isolated src/terrain/{golden,seam,worker,perf}.browser.test.ts`, `runner 1.00`, `budget = 4 ms`)

| Preset | L0 (`generateTile`) | L6 (`generateTile`) | Status |
| --- | ---: | ---: | --- |
| `great` | **`0.807 ms/tile`** (`0.807 ms` norm) | **`0.574 ms/tile`** | PASS (`< 4 ms` budget) |
| `orbital` | **`1.383 ms/tile`** (`1.383 ms` norm) | **`0.753 ms/tile`** | PASS (`< 4 ms` budget) |
| `small` | **`0.607 ms/tile`** (`0.607 ms` norm) | **`0.440 ms/tile`** | PASS (`< 4 ms` budget) |
| `tuned` | **`1.105 ms/tile`** (`1.105 ms` norm) | **`0.692 ms/tile`** | PASS (`< 4 ms` budget) |

(`heightAt = 0.880 us/call`, `sampleCoarse = 0.154 us/call`; all 4 Chromium test files / 13 tests passed in `3.79 s`, including bit-exact `golden/1-dev/terrain.json` and Web Worker tests.)

## Verification

- `node packages/worldgen/src/terrain/wasm/build.ts --check`: `terrain-kernel.wasm: 3908 bytes (<= 4096)`, PASS
- `pnpm biome check packages/worldgen/src/terrain/`: `22 files`, 0 warnings/errors
- `node tools/check/src/cli.ts`: `layers, imports, determinism, task files, wgsl` PASS
- `pnpm --filter @arcward/worldgen typecheck`: PASS
- `pnpm --filter @arcward/worldgen exec vitest run --project node`: `32 passed | 1 skipped (33)` (`204 passed | 1 skipped`) PASS
- `pnpm --filter @arcward/worldgen exec vitest run --project chromium-isolated src/terrain/{golden,seam,worker,perf}.browser.test.ts`: `4/4` (`13/13`) PASS in `3.79 s`
- `pnpm --filter @arcward/web build`: `469 modules`, `718 ms`, PASS
