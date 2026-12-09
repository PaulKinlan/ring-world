# 2026-12-09 — `3,322 B` zero-import WAT/WASM `flood-kernel` for `water/network` (`#736`)

- **Tool & model:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/perf-worldgen-water-network-wasm` (from `origin/main` at `05771e27`)
- **Ref:** `Refs #736`
- **Audit & target rationale (`#5702`):**
  - `packages/worldgen/src/features/` already ships `features-grid-kernel.wasm` (`3,543 B`) and `features-probe-kernel.wasm` (`4,086 B`), with `sector` grids at `~0.10 ms`.
  - `packages/worldgen/src/volume/` already ships `base-kernel.wasm` (`3,908 B`) and `volume-kernel.wasm` (`2,261 B`) accelerating padded voxel bake (`1.09 ms`, `11.21x`).
  - `packages/worldgen/src/water/network/` shipped `network-kernel.wasm` (`2,853 B`) for `province` & `lakes`, while `tree.ts` (`buildTree`) still ran pure TS 25-site Voronoi masking (`~921k` distance checks), smoothstep `routeNoise` + jitter, binary min-heap priority flood + closed basins, and downstream discharge accumulation (`~4.6–4.7 ms` per province on `small` / `tuned`, `~5.6 ms` on `small#1052`).
- **Conflict guard:** Zero edits to `*.browser.test.ts`, `index.ts`, `public.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`.

## Changes made

1. **Zero-import WAT/WASM module (`packages/worldgen/src/water/network/wasm/`):**
   - `flood-kernel.wat` -> `flood-kernel.wasm` (**`3,322 bytes <= 4,096 B`**, `0` imports, exports `mem`, `fillProvinceMask`, `applyRouteNoise`, `solvePriorityFlood`, `accumulateDischarge`). Implements exact `@arcward/rng` xxHash32 (`hash2`, `toUnit`), 5x5 Voronoi `CELL_IN` mask, integer-wrapped smoothstep routing noise + `CELL_SEA`, uint32 tie-breaker binary min-heap priority flood + closed basins, and reverse-order downstream discharge accumulation.
   - `build.ts` (`--check`) + `bytes.ts` (adds `WATER_FLOOD_KERNEL_WASM_B64` alongside existing `WATER_NETWORK_KERNEL_WASM_B64`).
   - `flood.ts`: `atob`-free `B64_LUT` decoder (`decodeWaterFloodWasmBase64`), `WebAssembly === undefined` / throwing-`Module` / oversized `mem.grow` TS fallback, dynamic view refresh, and test toggles.
2. **Drainage-tree bridge (`packages/worldgen/src/water/network/tree.ts`):**
   - Wires `fillProvinceMaskWasm`, `applyRouteNoiseWasm` (with `c < 1e12` int32 safety guard), `solvePriorityFloodWasm`, and `accumulateDischargeWasm` inside `buildTreeImpl(..., useWasm = true)` while keeping `buildTreeTs` and all TS fallbacks intact.
3. **Tests (`packages/worldgen/src/water/network/wasm/flood.test.ts`):**
   - Verifies `3,322 B <= 4,096 B` zero-import binary, `atob`-free `.wasm === bytes.ts` parity + conditional `build.ts --check`, `WebAssembly = undefined` & throwing `Module` TS fallback, bit-exact `Buffer.compare === 0` parity vs `buildTreeTs` across all 5 ring classes (`bishop`, `great`, `orbital`, `small`, `tuned`), invalid-input rejection without throwing, and Rule-9 constant `10x` `measureBudget` (`0` raw `performance.now()`).

## Speedup & verification

- `buildTree(small#1052, n=29929, order=6983)` via `measureBudget`: WASM **`2.843 ms`** vs TS `8.049 ms` (**`2.83x` faster**, `factor=1.00`, << `500 ms` Rule-9 10x limit; full `generateWaterNetwork` `network.test.ts` improved `small: 4.7 -> 2.6 ms`, `tuned: 4.6 -> 2.4 ms`, `great: 1.8 -> 1.0 ms`, `orbital: 1.7 -> 0.9 ms`, `bishop: 3.2 -> 1.9–2.0 ms`).
- Verified post-edit with `build.ts --check` (`network-kernel.wasm=2853B, flood-kernel.wasm=3322B`), `biome check` (`21` files), `@arcward/worldgen tsc --noEmit`, `src/water/network/*` Node Vitest (`5/5` files, `33/33` tests including `golden.test.ts`), full `@arcward/worldgen` Node Vitest (`66 passed | 1 skipped (67)` files / `389 passed | 1 skipped (390)` tests, pre-existing `overview/picture.test.ts` skip), `node tools/check/src/cli.ts`, `turbo run typecheck lint --affected`, and `@arcward/web run build`.
