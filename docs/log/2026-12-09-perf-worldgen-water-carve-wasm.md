# 2026-12-09 — `perf(worldgen/water-carve,wasm)` (`#1492`)

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Issue:** Closes `#1492` (`enhancement`, `size-M`)
- **Branch:** `antigravity/perf-worldgen-water-carve-wasm`

## Design Notes

- Hand-authored SIMD-free WAT/WASM kernel (`packages/worldgen/src/water/carve/wasm/carve-kernel.wat` -> **`2,137 B <= 4,096 B`**, compiled with `/opt/homebrew/bin/wat2wasm`, zero external imports, synchronous `new WebAssembly.Module` load, graceful TS fallback for environments disallowing dynamic Wasm compilation such as `workerd`):
  - `prepTopoAndMainUp(n, nx)`: builds `mainUp[n]`, `indeg[n]`, and drains Kahn topological BFS clamping monotonic downstream water surface levels `L[n]`.
  - `finalizeSegmentProps(count, seed, provinceId, cellM)`: computes half-widths `ha`/`hb`, segment length `sqrt(dx^2 + dy^2)`, exact `@arcward/rng` xxHash32 `hash2` meander lobes `m1`/`m2`, `valleyRadius`, levee reach, and total segment `reach`.
  - `buildBucketsPhase1` + `buildBucketsPhase2`: computes per-cell overlap histogram, prefix sums `bucketStart[0..n+1)`, dynamically grows linear memory if `totalItems` exceeds initial base, and scatters segment indices into `bucketItems`.
  - `buildLakeNear(nx, ny)`: evaluates the `2x2` lake stencil over `lakeIndex`.
- Zero edits to `packages/core`, `pnpm-lock.yaml`, `package.json`, `index.ts`, or `golden/**`; zero raw `performance.now()` in `*.test.ts`.

## Measurements & Checks

- `node packages/worldgen/src/water/carve/wasm/build.ts --check`: `carve-kernel.wasm: 2137 bytes (<= 4096)` (`0` Wasm imports)
- `pnpm exec biome check packages/worldgen/src/water/carve`: `Checked 11 files in 35ms. No fixes applied.` (`0` warnings/errors)
- `pnpm --filter @arcward/worldgen run typecheck`: PASS (`0`)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/water/carve/`: `3 passed (3)` (`13 passed (13)` in `2.28s`), bit-exact 0-ULP parity across all 5 presets (`small`, `orbital`, `great`, `bishop`, `tuned`) and `s = 0` seam provinces.
- `@arcward/perfkit` `measureBudget`: `[worldgen-water-carve-wasm] prepareProvince(106x106): WASM=0.383 ms vs TS=0.680 ms (1.78x, factor=1.00)` standalone (`0.500 ms` vs `0.842 ms`, `1.68x` under full suite).
- Full `@arcward/worldgen` Node suite (`pnpm --filter @arcward/worldgen exec vitest run --project node`): `51 passed | 1 skipped (52)` files (`277 passed | 1 skipped (278)` tests in `19.66s`, `src/overview/picture.test.ts` pre-existing skipped).
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models`.
- `pnpm turbo run typecheck lint --affected`: `6 successful, 6 total` (`@arcward/worldgen`, `@arcward/sim`, `@arcward/web`).
- `pnpm --filter @arcward/web build`: PASS (`built in 707ms`).
