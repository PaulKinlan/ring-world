# Log — `glacial-icecap-v1` zero-import `<= 4 KiB` WAT/WASM tile kernel

- **Date:** 2026-12-11
- **Agent:** `[antigravity auto]` (`worldgen-terrain`)
- **Branch:** `antigravity/perf-wasm-glacial-icecap`
- **Tracking:** `Refs #736, #2219`

## What changed

- Added `packages/worldgen/src/generators/glacial-icecap-wasm/`:
  - `glacial-icecap-kernel.wat` / `glacial-icecap-kernel.wasm` (**`2,770 B <= 4,096 B`**) / `bytes.ts`: zero-import, static 2-page (`128 KiB`, `0 memory.grow`, `OUT_MAT` ends at `125,697 <= 131,072 B`) WAT/WASM L0–L7 tile kernel evaluating `macroFbm` (`fbm2`), optional `snowDrift` (`fbm2`) + 1-octave `massifRidge` (`ridged2`), bit-exact `$floorMod1`, polar ice-dome/nunatak/outlet/bay blending, `minH`/`maxH`, and 65×65 `Uint8Array` material IDs.
  - `build.ts`: deterministic `wat2wasm` builder + `--check` freshness verifier enforcing `<= 4,096 B` and `0` imports.
  - `runtime.ts`: synchronous lazy `WebAssembly.Module` + `WebAssembly.Instance` runtime with pure-TS LUT base64 decoder (`atob`/`Buffer`-free), per-row `rowOutletWarp` precomputation via `@arcward/detmath` `dsin`, finite/period/wrap/i32-range guards, integer bit-shift period bounds, and transparent fallback to pure TS.
  - `wasm.test.ts`: byte/page/import/`build.ts --check`/decoder guards, 0-ULP `Uint32Array` bit-exact height + exact material parity across `small`/`bishop`/`great` open rings (incl. coarse-probed nunatak rock & bay water tiles & `s = 0 / C` seams), `islandThree` closed cylinders (incl. non-PoT L7 `ts = 2`), multi-ring isolation, buffer independence, missing-`WebAssembly` fallback, and Rule-9 `@arcward/perfkit` `measureBudget` check.
- Wired `evalGlacialIcecapTileWasm(...)` into `packages/worldgen/src/generators/glacial-icecap-v1.ts` inside `icecapGenerateTile`, retaining the full pure-TS fallback path unchanged.

## Measurements

- Binary size: `glacial-icecap-kernel.wasm` = **`2,770 bytes`** (`<= 4,096 B` synchronous main-thread limit), `0` imports, static 2-page memory (`131,072 B`, `0 memory.grow`).
- `dunes-icecap.test.ts`: `glacial-icecap-v1 L0 tile: 0.18 ms` (normalised, down from `7.54 ms` pure TS).
- `glacial-icecap-wasm/wasm.test.ts --repeats 5` (6 runs, `measureBudget`):
  - `wasm = 0.175–0.182 ms` (`normalisedMs = 0.155–0.181 ms`, `runnerFactor = 1.00–1.17`) vs `ts = 7.906–8.589 ms` (**`~44.3×–47.4×`**, real budget `20 ms`, Rule-9 10× cap `200 ms`).
- 0-ULP bit-exact `Float32Array` height parity and exact `Uint8Array` material parity verified across all probes (open rings + closed cylinders + L0/L2/L4/L6/L7).

## Checks

- `node --experimental-strip-types packages/worldgen/src/generators/glacial-icecap-wasm/build.ts --check`: PASS (`2,770 bytes`)
- `pnpm --filter @arcward/worldgen exec vitest run src/generators/glacial-icecap-wasm/wasm.test.ts --repeats 5`: PASS (`4/4` × 6)
- `pnpm --filter @arcward/worldgen exec vitest run src/generators/dunes-icecap.test.ts`: PASS (`3/3`)
- `pnpm --filter @arcward/worldgen typecheck && pnpm --filter @arcward/worldgen lint`: PASS
- `pnpm check --browser=none`: recorded on PR / board after commit. Full `pnpm check` (incl. Chromium/WebGPU) queued for `[chromium-slot]`.
