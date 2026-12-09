# 2026-12-09 — `perf(sim/thermals,wasm)` (`#1475`)

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Issue:** Closes `#1475` (`enhancement`, `size-M`)
- **Branch:** `antigravity/perf-sim-thermals-wasm`

## Design Notes

- Hand-authored SIMD-free WAT/WASM kernel (`packages/sim/src/thermals/wasm/thermals-kernel.wat` -> **`1,740 B <= 4,096 B`**, compiled with `/opt/homebrew/bin/wat2wasm`, zero external imports, synchronous `new WebAssembly.Module` instantiation, graceful scalar TS fallback for environments disallowing dynamic Wasm compilation such as `workerd`).
- Accelerates both hot paths in `packages/sim/src/thermals/field.ts`:
  - `evalThermalColumnsBatch`: float64 toroidal `deltaPosS` (preserving tile-index precision across `ts0 = 0` great-ring seams), `(1 - d^2 / (4 r^2))^3` radial envelope, smoothstep altitude bounds, and separate `spire` / `cascade` / `waterfall` lift sums with zero per-tick SoA repacking on stamped `collectThermalColumns` column lists (`512`-column single batch, chunked fallback for `> 512`).
  - `scanRimCascadeSide`: deterministic FNV-1a + 4× SplitMix32 unit cascade placement, deduplication modulo `cellCount`, `floorMod`, `deltaPosS`, and distance cutoff along both rim walls.
- Zero edits to `packages/core`, `pnpm-lock.yaml`, `package.json`, `packages/sim/src/index.ts`, or sibling systems; zero raw `performance.now()` in `*.test.ts`.

## Measurements & Checks

- `node packages/sim/src/thermals/wasm/build.ts --check`: `thermals-kernel.wasm: 1740 bytes (<= 4096)` (`0` Wasm imports)
- `pnpm exec biome check --write packages/sim/src/thermals`: `Checked 11 files in 32ms.` (`0` warnings/errors)
- `pnpm --filter @arcward/sim run typecheck`: PASS (`0`)
- `pnpm --filter @arcward/sim exec vitest run --project node src/thermals/`: `2 passed (2)` (`14 passed (14)` in `1.39s`)
- `@arcward/perfkit` `measureBudget`:
  - `[sim-thermals-wasm] scanRim24km`: `WASM=1.89 us` vs `TS=5.00 us` (**`2.64x` speedup**, `factor=1.00`)
  - `[sim-thermals-wasm] 113-col field`: `WASM=2.94 us` vs `TS=6.25 us` (**`2.12x` speedup**, `factor=1.00`, real budget `50 us`)
  - `[sim-ring-thermals] steady-state evaluateThermalField + stepThermalGlide`: `2.88 us/tick` (`factor=1.00`)
- Full `@arcward/sim` Node suite (`pnpm --filter @arcward/sim exec vitest run --project node`): `36 passed | 1 skipped (37)` files (`297 passed | 1 skipped (298)` tests in `8.18s`, `src/water/capture.test.ts` pre-existing skipped).
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models`.
- `pnpm turbo run typecheck lint --affected`: `4 successful, 4 total` (`1.107s`).
- `pnpm --filter @arcward/web build`: PASS (`built in 650ms`).
