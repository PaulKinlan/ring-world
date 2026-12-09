# Session Log: perf(worldgen/volume,wasm) — #1513

- **Tool / Model:** `antigravity gemini-flash-next` (`render-taa` swarm worker)
- **Issue:** `#1513` (`perf-worldgen-volume-raycast-wasm`)
- **Branch:** `antigravity/perf-1513-worldgen-volume-wasm` (merged `origin/main@545a3765`)
- **Completed:** `2026-12-09T07:12Z`

## What Was Built
1. **`packages/worldgen/src/volume/wasm/`** (`build.ts`, `bytes.ts`, `runtime.ts`, `index.ts`):
   - `base-kernel.wat` / `base-kernel.wasm` (**`3,908 B <= 4,096 B`**, imports only `@arcward/detmath` `dsin`/`dcos`, synchronous `new WebAssembly.Module` load):
     - Great-Ring safe `f64` `$normaliseSU` (`tilesAround0 = 15,020,740,608 > 2^31`)
     - Exact scalar `$evalNoise2` (unified `fbm2`/`ridged2`), 9-cell `$evalProvinceBlend` with `(ix, iy)` cache, `$evalBaseAtImpl`, `fillBaseGridRect`, and `evalBaseFoundationAt`
   - `volume-kernel.wat` / `volume-kernel.wasm` (**`2,261 B <= 4,096 B`**, **zero imports**, synchronous `new WebAssembly.Module` load):
     - Bit-exact ECMAScript-rounding `$quantiseSdf` (`Math.round` tie-to-`+Infinity` parity), `$dequantiseSdf`, `scanColumnSurface` (`0.5 m` downward scan + 16-iteration `solidH` bisection in `ground.ts`), and `fillPaddedVoxels` (3D padded SDF + subsurface stratification loop in `field.ts`)
   - Graceful pure-TS fallback (`setForceVolumeTsFallback` tested) for runtimes disallowing dynamic Wasm compilation (`workerd`).
2. **Wired cleanly inside `packages/worldgen/src/volume/{column-cache,foundation,field,ground,raycast}.ts`** (`0` edits to `packages/core`, `pnpm-lock.yaml`, `package.json`, `index.ts`, `terrain/**`, or `golden/**`).
3. **Added `packages/worldgen/src/volume/wasm.test.ts`**:
   - Verifies `<= 4,096 B` module bounds & sync compilation, `0-ULP` parity across all 5 ring classes (`small`, `bishop`, `tuned`, `great`, `orbital`) including `condition: 'wrecked'`, `ts0=0` seam wraps, `fillPaddedChunk` (`18^3`, `34^3` LOD 0, `18^3` LOD 1), `sampleVolumeInto`, `groundWithVolume` (`.heightAt`, `.sweepCapsule`), and `raycastVolume` (untouched + edited).
   - Uses `@arcward/perfkit` `measureBudget` with Rule-9 `10x` constant ceilings (`0` raw `performance.now()`).

## Verified Measurements (Node, runner factor `1.00`)
- `node packages/worldgen/src/volume/wasm/build.ts --check`: `base-kernel.wasm = 3,908 B`, `volume-kernel.wasm = 2,261 B` PASS
- `pnpm exec biome check packages/worldgen/src/volume`: `16` files `0` errors PASS
- `node tools/check/src/cli.ts`: PASS
- `vitest run --project node src/volume/wasm.test.ts` (`4/4`):
  - `fillPaddedChunk(34^3 x 8)`: **`11.41 ms -> 0.89 ms` (`12.83x`)** (Rule-9 ceiling `< 30 ms`)
  - `groundWithVolume.heightAt(100)`: **`3.34 ms -> 0.41 ms` (`8.11x`)** (Rule-9 ceiling `< 20 ms`)
  - `getColumnSlice(8 cold 16x16)`: **`3.68 ms -> 0.79 ms` (`4.65x`)** (Rule-9 ceiling `< 40 ms`)
  - `raycastVolume(40x 400m untouched)`: **`28.81 ms -> 6.62 ms` (`4.35x`)** (Rule-9 ceiling `< 150 ms`)
  - `raycastVolume(60x mixed edited)`: **`8.79 ms -> 3.24 ms` (`2.72x`)** (Rule-9 ceiling `< 100 ms`)
- `vitest run --project node src/volume/volume.test.ts` (`12/12`):
  - `untouchedSample`: **`6.82 us` baseline -> `0.97-1.08 us`**
  - `foundationHeightAt`: **`7.02 us` baseline -> `1.02-1.09 us`**
  - `fillPaddedChunk(18^3) warm`: **`0.217 ms` baseline -> `0.033-0.036 ms`**
- `@arcward/worldgen` Node suite: `51 passed | 1 skipped (52)` (`278 passed | 1 skipped (279)`, pre-existing skip in `src/overview/picture.test.ts`) PASS in `18.79 s`
- `pnpm exec turbo typecheck lint --affected`: `6/6` PASS in `1.493 s`
- `pnpm --filter @arcward/web build`: `673` modules built in `734 ms` PASS
