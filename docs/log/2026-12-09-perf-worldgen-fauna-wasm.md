# 2026-12-09 — `perf-worldgen-fauna-wasm` (`#1412`)

**Tool / Model:** `[antigravity gemini-flash-next]`  
**Issue:** `#1412` (`[perf] WAT/WASM placement kernel for worldgen placeFaunaCell`)  

## What Was Built

Accelerated `placeFaunaCell` in `packages/worldgen/src/fauna/place.ts` with a synchronous `<= 4,096 B` zero-import WAT/WASM kernel (`packages/worldgen/src/fauna/wasm/**`) while preserving the full scalar TS fallback (`groundAndWaterAt` + `heightAt`, `workerd`-safe), exact bit-for-bit `HerdTile` determinism across all 5 ring presets and `golden/1-dev/fauna.json`, and `Float64Array` tile indices safe at Great Ring `s = 0` seams (`9.6e11 m`):

- **`packages/worldgen/src/fauna/wasm/fauna-place-kernel.wat` & `fauna-place-kernel.wasm`:**
  - Compiles via `wat2wasm` to **`3,164 bytes`** (`<= 4,096 B` synchronous `new WebAssembly.Module` cap).
  - Evaluates uncarved terrain base heights (`evalBaseHeightNormalised` including builder, Voronoi province blends with 9-cell cache, terraced octaves, fBM, and ridged noise) for all `<= 16` surviving subgrid candidates and their `+2 m` slope probe triplets in a single batched Wasm call (`evalFaunaBasePointsBatch`), caching noise lattice gradients across neighboring `(base, +2s, +2u)` points.
- **`packages/worldgen/src/fauna/wasm/build.ts` & `bytes.ts`:** Reproducible `.wat -> .wasm -> base64 bytes.ts` build script and `--check` parity verifier enforcing the `4,096 B` limit.
- **`packages/worldgen/src/fauna/wasm/runtime.ts` & `packages/worldgen/src/fauna/place.ts`:**
  - `fillFaunaWasmTriplet` normalises `(ts0, s)` into `Float64Array` buffers (preventing 32-bit overflow on Great Ring `ts0 ~ 1.5e10`) and deduplicates shared `u` / `s` terms across probe triplets.
  - `place.ts` runs `carvePoint` on the precomputed Wasm `outBaseH` values for `groundH` and dry-land slope probes, falling back cleanly to `groundAndWaterAt` / `heightAt` when dynamic Wasm is unavailable (`setFaunaWasmDisabled(true)` test hook verified).
- **`packages/worldgen/src/fauna/wasm/wasm.test.ts`:** Verifies `3,164 B <= 4,096 B`, `WebAssembly.validate`, exact binary parity with committed `.wasm`, bit-for-bit `HerdTile` equality with scalar TS across all 5 ring presets, negative seam wrap `cs = -1`, and live `EcologyGrid`, plus `measureBudget` speedup (`0` raw `performance.now()`).

## Verification & Measurements (`antigravity/perf-1412-worldgen-fauna-wasm`)

- **WASM parity & build check:** `node packages/worldgen/src/fauna/wasm/build.ts --check` — `fauna-place-kernel.wasm: 3164 bytes (<= 4096)`, PASS.
- **Isolated `src/fauna/` suite (`factor=1.00`):** `vitest run src/fauna/fauna.test.ts src/fauna/wasm/wasm.test.ts src/fauna/golden.test.ts` — `3/3` (`10/10`) PASS:
  - `wasm.test.ts`: **`placeFaunaCell WASM=0.0852 ms` (`norm 0.0852 ms`) vs `TS=0.2238 ms` (`2.62x` faster, `< 1.5 ms` real / `< 15.0 ms` CI cap)**.
  - `fauna.test.ts`: `placeFaunaCell = 0.1008 ms` (vs `0.2651 ms` baseline).
  - `golden.test.ts`: `golden/1-dev/fauna.json` matched bit-for-bit (`PASS`).
- **Biome:** `pnpm exec biome check --write packages/worldgen/src/fauna/` — `Checked 12 files`, PASS.
- **Repo invariants:** `node tools/check/src/cli.ts` — `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions`.
- **Workspace typecheck & lint:** `pnpm turbo run typecheck lint --affected` — `6/6` tasks successful.
- **Full `@arcward/worldgen` Node suite:** `pnpm --filter @arcward/worldgen exec vitest run --project node` — `46 passed | 1 skipped (47)` files, `261 passed | 1 skipped (262)` tests (`1` pre-existing skipped test in `src/overview/picture.test.ts`).
- **Web bundle smoke check:** `pnpm --filter @arcward/web build` — succeeded cleanly (`765ms`).
