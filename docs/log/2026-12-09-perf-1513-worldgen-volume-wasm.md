# Session Log: perf(worldgen/volume,wasm) — #1513

- **Tool / Model:** `antigravity gemini-flash-next` (`render-taa` swarm worker)
- **Issue:** `#1513` (`perf-worldgen-volume-raycast-wasm`)
- **Branch:** `antigravity/perf-1513-worldgen-volume-wasm` (from `origin/main@b264a69f`)
- **Started:** `2026-12-09T06:58Z`

## Baseline Profile (Bishop / Small Presets, Node 24)
Measured on `origin/main` before WAT/WASM acceleration:
- `src/volume/volume.test.ts` + `guards.test.ts`: `20/20` tests in `8.82s`.
- `evalBaseHeightNormalised` vs `carvePoint`: `18.48 ms` vs `1.29 ms` per `5,000` calls (`93.5%` of `heightAt` CPU is `evalBaseHeightNormalised(..., 12)`).
- `raycastGround` (`200` rays, `small`): `277.61 ms` (`1.39 ms/ray`); `raycastVolume` with edits (`200` rays): `227.14 ms`.
- `shortEditedRay` (`bishop`, `25 m`, `200` rays): `43.98 ms` (`0.220 ms/ray`).
- `groundWithVolume.heightAt` (`bishop`, `200` edited-column queries): `9.41 ms`.
- `getColumnSlice` (`20` cold `16x16` slices, `bishop`): `23.68 ms` (`1.18 ms/slice`).
- `fillPaddedChunk` (`lod=0`, `34^3`, `20` warm calls): `33.24 ms` (`1.66 ms/block`); `18^3` (`50` warm calls): `15.38 ms` (`0.308 ms/block`).

## Planned Scope
Strictly inside `packages/worldgen/src/volume/**` + this log file:
1. `packages/worldgen/src/volume/wasm/volume-kernel.wat` / `.wasm` (`<= 4,096 B`), `build.ts`, `bytes.ts`, `runtime.ts`, `index.ts`.
2. Wire WASM kernels with graceful pure-TS fallbacks (`workerd`-safe) into `column-cache.ts`, `field.ts`, `ground.ts`, and `raycast.ts`.
3. Add `packages/worldgen/src/volume/wasm.test.ts` (parity across all 5 ring classes + seam `ts0=0` + Great Ring `tilesAround0 > 2^31`, Rule-9 `@arcward/perfkit` `measureBudget`, `0` raw `performance.now()`).
