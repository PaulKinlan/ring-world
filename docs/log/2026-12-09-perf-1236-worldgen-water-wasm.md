# 2026-12-09 — `perf-1236-worldgen-water-wasm` (`packages/worldgen/src/water/**`)

**Agent:** `[antigravity gemini-flash-next]`
**Closes:** `#1236`

## Summary

Implemented a hand-written WebAssembly Text (`.wat` -> `.wasm`) banded masked lattice ground-height kernel accelerating `@arcward/worldgen` province drainage tree construction (`water/network/tree.ts`) and fine sub-lattice refinement (`water/fine/sublattice.ts`), paired with a zero-box typed-array SoA refactor for `prepareProvince` (`water/carve/prepare.ts`), preserving 0-ULP bit-exact parity and full golden compatibility.

## Files Changed

- `packages/worldgen/src/water/wasm/water-ground-kernel.wat` + `water-ground-kernel.wasm` (**`3,802 bytes` <= 4,096 B** sync cap, 4 pages = 256 KiB linear memory, `WebAssembly.validate` & `build.ts --check` PASS):
  - Evaluates bit-exact uncarved terrain ground (`evalBaseHeightNormalised`) across arbitrary rectangular `(nx <= 256, ny <= 256)` grids in bands of `<= 4,096` cells, hoisting column coordinates/hashes (`nx` vs `nx*ny`), row builder/rim terms (`ny` vs `nx*ny`), register-caching lattice cell gradients (guarded by explicit `$hasGrad` flag across masked gaps), caching 9-cell province Voronoi sites across contiguous `(ix, iy)` cells, and skipping out-of-province (`!CELL_IN`) cells & empty rows (`ROW_ANY`).
  - Uses trap-free `i32.wrap_i64(i64.trunc_f64_s(...))` for great-ring lattice coordinates and imports `@arcward/detmath` `env.dsin` directly for terraced provinces.
- `packages/worldgen/src/water/wasm/build.ts` (`--check`), `bytes.ts`, `runtime.ts` (zero-alloc linear-memory band runner, per-`ringKey` table cache, and clean `try/catch` pure-TS fallback for `workerd`).
- `packages/worldgen/src/water/network/tree.ts` & `packages/worldgen/src/water/fine/sublattice.ts`: route `buildTree` (`CELL_IN` masked) and `buildSubLattice` ground loops through `fillWaterBaseGridWasm` with transparent pure-TS fallback (`buildTreeTs` / `buildSubLatticeTs` exported internally for parity/speedup tests). Also hoist column `sw` / `gi` in `buildTree` & `buildSubLattice`.
- `packages/worldgen/src/water/carve/prepare.ts`: eliminates `segs: number[][]` boxed segment arrays and 16 separate `field(k)` passes using reusable growable typed-array SoA scratch buffers (`ax..reach`, `flags`) copied once to exact-length typed arrays.
- `packages/worldgen/src/water/wasm.test.ts`: validates sync Wasm cap/validate, 0-ULP bit-exact (`Float64` bit pattern) parity between `buildTree` vs `buildTreeTs` and `buildSubLattice` vs `buildSubLatticeTs` across all 5 ring presets (`great`, `orbital`, `small`, `tuned`, `bishop`), seams, rims, and `condition: 'wrecked'` terraced rings, plus `@arcward/perfkit` `measureBudget` speedup tests (`0` `performance.now()`).

## Measurements (`@arcward/perfkit` `measureBudget`)

### Node (`vitest --project node`, `wasm.test.ts` / `network.test.ts` / `fine.test.ts`)

- **Direct TS vs WASM (`wasm.test.ts`, isolated):**
  - `buildTree (tuned)`: `7.99 ms -> 3.74 ms` (**`2.14x` speedup**); `prepareProvince = 2.20 ms`
  - `buildTree (small)`: `9.61 ms -> 3.82 ms` (**`2.51x` speedup**); `prepareProvince = 1.88 ms`
  - `buildTree (great)`: `4.02 ms -> 1.59 ms` (**`2.52x` speedup**); `prepareProvince = 0.81 ms`
  - `buildSubLattice (tuned 16×16)`: `0.432 ms -> 0.207 ms` (**`2.08x` speedup**)
- **Full-suite `generateWaterNetwork` (`network.test.ts`, `budget = 50 ms`, before -> after under 33/34-file concurrent load):**
  - `tuned`: `13.5 ms -> 4.9 ms` (`2.76x`)
  - `small`: `11.1 ms -> 5.3 ms` (`2.09x`)
  - `bishop`: `6.9 ms -> 3.6 ms` (`1.92x`)
  - `great`: `3.7 ms -> 2.0 ms` (`1.85x`)
  - `orbital`: `3.7 ms -> 1.8 ms` (`2.06x`)
- **Full-suite fine lattice & cold L12 (`fine.test.ts`, before -> after under 33/34-file concurrent load):**
  - `fine water lattice tuned`: `1.05 ms/leaf -> 0.33 ms/leaf` (`3.18x`)
  - `fine water lattice great (depth 3)`: `1.36 ms/leaf -> 0.53 ms/leaf` (`2.57x`)
  - `L12 tile tuned`: `cold = 207.00 ms -> 35.00 ms`, `warm = 3.98 ms -> 1.16 ms` (`0.67 ms` norm)
  - `L12 tile great`: `cold = 159.00 ms -> 26.00 ms`, `warm = 0.56 ms` (`0.36 ms` norm)
  - `L12 tile orbital`: `warm = 1.06 ms` (`0.63 ms` norm)

## Verification

- `node packages/worldgen/src/water/wasm/build.ts --check`: `water-ground-kernel.wasm: 3802 bytes (<= 4096)`, PASS
- `pnpm biome check packages/worldgen/src/water/`: `32 files`, `0` warnings/errors
- `node tools/check/src/cli.ts`: `layers, imports, determinism, task files, wgsl, lockfile, decisions` PASS
- `pnpm turbo run typecheck lint --affected`: `6/6` PASS
- `pnpm --filter @arcward/worldgen exec vitest run --project node`: `33 passed | 1 skipped (34)` (`210 passed | 1 skipped`) PASS
- `pnpm --filter @arcward/worldgen exec vitest run --project chromium-isolated src/water/network/golden.browser.test.ts src/terrain/perf.browser.test.ts`: `2/2` PASS in `2.99 s` (`runner 1.00`, `L0 = 0.603–1.373 ms`, `L6 = 0.463–0.718 ms`, `heightAt = 0.864 us`)
- `pnpm --filter @arcward/web build`: `499 modules`, PASS
