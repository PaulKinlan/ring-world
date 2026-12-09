# Log: Accelerate `render/trees` Per-Frame Level-2 Tile Culling & Sort in WAT/WASM

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`, worker `render-taa`)
- **Date:** 2026-12-09
- **Refs:** `#736`
- **Branch:** `antigravity/perf-render-trees-cpu-wasm`

## Audit & Findings

Audited all pure-TS CPU loops under `packages/render/src/trees/`:
- `packPlantTile` (`residency.ts`) and `interleaveTreeVertices` (`meshes.ts`) already had a `2,159 B` WAT/WASM kernel (`trees-kernel.wat`), with `packPlantTile(4096)` measuring `0.0470 ms` WASM vs `0.6963 ms` TS (`14.8x` speedup).
- **`selectPlantTilesInto` (`packages/render/src/trees/residency.ts`)** still ran every frame on bare `/` in pure TypeScript: scanning up to ~`676` level-2 tile cells (`3000 m` disc), wrapping coordinates across the ring seam via `deltaAlong`, testing horizontal frustum wedge planes, computing `minDistM`/`maxDistCorner`, and insertion-sorting up to `481` `SelectedPlantTile` objects (`0.2423 ms` TS in isolated Vite SSR benchmark).
- `decodeBase64Bytes` in `packages/render/src/trees/wasm.ts` also relied on `globalThis.atob` / `Buffer.from` instead of an `atob`-free pure-JS `B64_LUT`.

## What Was Changed

1. **`packages/render/src/trees/wasm/trees-kernel.wat`, `trees-kernel.wasm`, `bytes.ts`**
   - Added zero-import export `select_plant_tiles(cfg)` (`f64` coordinate wrapping preserving `53`-bit precision on great rings > `2^31` tiles, exact `NEAR_KEEP_RADIUS_M = 512` safety ring, horizontal frustum wedge dot products, non-trapping `f64.trunc` + `f64.floor`, and stable in-place index insertion sort).
   - Compiled module size: **`3,409 B <= 4,096 B`** (`node packages/render/src/trees/wasm/build.ts --check` passed).
2. **`packages/render/src/trees/wasm.ts`**
   - Replaced `atob` / `Buffer.from` base64 decoding with a pure-JS `B64_LUT` decoder.
   - Added `selectPlantTilesWasm` runner wiring into `select_plant_tiles`, updating cached `SelectedPlantTile` slots (reusing `keyStr` when `(ts, tu)` match) and returning `-1` cleanly whenever WASM is disabled, unavailable, or `capNeed > 16_384`.
3. **`packages/render/src/trees/residency.ts`**
   - Delegated `selectPlantTilesInto` to `selectPlantTilesWasm` with transparent fallback to `selectPlantTilesTs`.
4. **`packages/render/src/trees/wasm.test.ts`**
   - Added conditional `build.ts --check` verification (`if (resolveWat2Wasm())`).
   - Added parity tests for `selectPlantTilesInto` vs `selectPlantTilesTs` across small-ring seam wrap, `9.6e11 m` great ring (`nAround > 2^31`), tiny wrap, out-of-bounds width, invalid inputs, and `setTreesWasmEnabledForTests(false)` fallback.
   - Added cold `WebAssembly === undefined` and throwing `WebAssembly.Module` tests via isolated module resets.
   - Added `selectPlantTilesInto(3000m)` `measureBudget` assertion (Rule-9 `10x` ceiling `< 1.0 ms`, `0` raw `performance.now()`).

## Measurements & Verification

- Isolated Vite SSR microbenchmark (`3000 m` high-quality disc, `481` selected tiles):
  - `selectPlantTilesTs`: `0.2423 ms`
  - `selectPlantTilesInto` (WASM): `0.0417 ms` (**`5.81x` speedup**)
- `node packages/render/src/trees/wasm/build.ts --check`: PASS (`3,409 B <= 4,096 B`, `0` imports).
- `pnpm exec biome check --write ...`: PASS (`Checked 5 files`, `0` warnings).
- `pnpm --filter @arcward/render typecheck`: PASS (`tsc --noEmit -p tsconfig.json`).
- `pnpm --filter @arcward/render exec vitest run src/trees --project node`: PASS (`7/7` files, `47/47` tests; `[render-trees-wasm] packPlantTile(4096): norm=0.0756 ms; interleaveTreeVertices(4096): norm=0.0258 ms; selectPlantTilesInto(3000m): norm=0.0693 ms`).
- `pnpm --filter @arcward/render exec vitest run --project node`: `149/150` files (`982/983` tests) passed; `1` unrelated pre-existing `origin/main` failure in `src/groundcover/pass.test.ts:455` from `#2204` (`7f5bd493`), outside this task's scope (`0` edits to `groundcover/`).
- `pnpm --filter @arcward/web build`: PASS (`vite build`, `799ms`).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`).
