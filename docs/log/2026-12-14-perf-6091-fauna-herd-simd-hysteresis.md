# perf(sim): Fixed-Width v128 SIMD in `herd-kernel.wat` & 64 m Local-Window Hysteresis (#6091)

- **Issue:** #6091 (`perf(sim): add Fixed-Width v128 SIMD to fauna herd-kernel.wat and 64m local-window hysteresis`)
- **Scope:** `packages/sim/src/fauna/**` + this log file

## Summary

1. **Fixed-Width `v128` SIMD in `herd-kernel.wat` (`<= 4,096 B` sync WASM budget)**
   - Added 2-wide `f64x2` / `i32x4` / `f32x4` Fixed-Width SIMD (`0` `relaxed_*` ops) in `packages/sim/src/fauna/herd-wasm/herd-kernel.wat` (and regenerated `herd-kernel.wasm` + `bytes.ts` at **4,074 bytes <= 4,096 B**, 0 imports, single page `memory 1 1`, no `memory.grow`):
     - `$eco_pair_diff`: evaluates neighbor `(idxA, idxB)` ecology suitability scores in parallel using `v128.load64_zero` / `v128.load64_lane`, `i32x4.splat` / `i32x4.replace_lane`, `f64x2.convert_low_i32x4_u`, and vectorized `f64x2` suitability math, maintaining strict `0-ULP` parity with TypeScript.
     - `$advance_herds`: vectorizes flee-timer countdown (`$flee_simd`) two herds at a time via `f64x2.promote_low_f32x4`, `f64x2.gt`, `v128.bitselect`, and `f32x4.demote_f64x2_zero`, and pairs `[cosV, sinV] * step` updates with `f64x2.mul`.
     - `$steer_herds` / `$steer_loop`: pairs `(g0, g1)` force clamping and accumulation (`f64x2.min`/`max`/`add`), loads weather push pairs via `v128.load offset=56/80`, and applies `f64x2.mul` heading updates while handling odd herd counts cleanly via scalar tails.
   - Added odd-count tail safety (`activeN = 47`) and `f64x2.` WAT verification in `packages/sim/src/fauna/herd-wasm/wasm.test.ts`.

2. **64 m Boundary Hysteresis & `O(1)` Incremental Window Reuse (`local-window.ts`, `state.ts`)**
   - Exported `FAUNA_WINDOW_HYSTERESIS_M = TILE_BASE_M` (`64`), `resetFaunaWindowState`, and `selectCenterCellWithHysteresis` in `packages/sim/src/fauna/local-window.ts`.
   - When the player already has a loaded `3x3` center cell `(cx, cz)` on the same ring and season without a large teleport (`distSq < JUMP_RELOAD_DIST_SQ` where `256 m` triggers immediate reload), `selectCenterCellWithHysteresis` retains `(cx, cz)` until the player moves at least `64 m` past the center cell's `[cx*cellSize, (cx+1)*cellSize]` / `[cz*cellSize, (cz+1)*cellSize]` bounds, eliminating reload thrash when oscillating across a cell boundary.
   - Replaced `O(herds * 9)` survival scans with `O(1)` toroidal `toroidalDelta` herd compaction inside `reloadLocalHerdsWindow` and tracked per-slot completeness via `loadedSlotComplete` (`Uint8Array(9)`) so overlapping `6/9` cells (including empty `0`-herd cells and ecology-enabled runs) skip redundant `placeFaunaCell` work cleanly.
   - Consolidated window resets in `packages/sim/src/fauna/state.ts` via `resetFaunaWindowState(rt.window)` on runtime reset, ground/ecology provider swaps, and ring switches.
   - Added hysteresis oscillation & ring-switch reset regression coverage in `packages/sim/src/fauna/fauna.test.ts`.

## Verification & Measurements

- **WASM sync size & WAT check (`node packages/sim/src/fauna/herd-wasm/build.ts --check`):**
  - `herd-kernel.wasm`: **4,074 bytes** (`<= 4,096 B` sync instantiation limit, `0` imports).
- **Biome / Typecheck (`packages/sim`):**
  - `pnpm --filter @arcward/sim exec biome check --write src/fauna/`: 20 files checked, 0 errors.
  - `pnpm --filter @arcward/sim typecheck`: 0 errors.
- **Fauna Unit & WASM Parity Tests (`pnpm --filter @arcward/sim exec vitest run --project node src/fauna/`):**
  - 5/5 test files, **38/38** tests passed (including `0-ULP` herd WASM/TS parity with `activeN = 47`, boundary hysteresis, and ring-switch resets):
    - `[sim-fauna-herd-wasm] stepFauna(great+ecology): wasm=0.0113 ms/tick vs ts=0.0186 ms/tick (1.66x)`
    - `[sim-fauna-wasm] stepCreatures(192): wasm=0.0246 ms/tick vs ts=0.0566 ms/tick (2.30x)`
    - `[sim-fauna] creatures=118 tick=0.0853 ms`
    - `[sim-fauna-migration] creatures=192 tick=0.0249 ms`
- **`sim-tick` Node Benchmark (`vitest bench --run --project "node (bench)" src/sim-tick.bench.ts`):**
  - `stationary` (before -> after):
    - Pure TS: `p50=752.40 us` (`fauna 105.45 us`) -> `p50=700.00 us` (`fauna 99.64 us`)
    - WASM: `p50=663.06 us` (`fauna 59.53 us`) -> `p50=637.13 us, p95=780.57 us, max=873.38 us` (`fauna 54.55 us`, `1.83x` vs TS)
  - `cruise-60mps` (before -> after):
    - Pure TS: `p50=200.58 us` (`fauna 116.42 us`) -> `p50=180.21 us, p95=256.00 us` (`fauna 104.55 us`)
    - WASM: `p50=92.31 us, p95=125.96 us` (`fauna 45.90 us`) -> `p50=89.25 us, p95=116.13 us, max=217.83 us` (`fauna 46.67 us`)
  - `fast-flight-150mps` (before -> after):
    - Pure TS: `p50=171.29 us` (`fauna 122.25 us`) -> `p50=159.13 us, p95=182.06 us` (`fauna 130.99 us`)
    - WASM: `p50=92.83 us, p95=118.27 us` (`fauna 54.16 us`) -> `p50=89.31 us, p95=116.61 us` (`fauna 53.17 us`)
  - `cell-boundary-crossing` (`64 m`/tick monotonic jumps, before -> after):
    - Pure TS: `p50=263.58 us, p95=853.10 us` (`fauna 138.21 us`) -> `p50=259.31 us, p95=596.49 us` (`fauna 150.69 us`)
    - WASM: `p50=129.75 us, p95=700.37 us, max=1061.33 us` -> `p50=134.44 us, p95=443.10 us` (**-36.7%**), `max=663.75 us` (**-37.5%**) (`fauna 85.53 us` mean across leading-edge creature spawns)
