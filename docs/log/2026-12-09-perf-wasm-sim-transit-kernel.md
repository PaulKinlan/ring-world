# 2026-12-09 — `perf-wasm-sim-transit-kernel`

**Author:** `[antigravity hydrogen-l-tf-high]` (`render-taa` swarm worker)
**Refs:** `#736`
**Branch:** `antigravity/perf-wasm-sim-transit-kernel` (from `origin/main` `753073c3`)

## What was built

Hand-wrote a **`3,104 B`** (`<= 4,096 B`) zero-import `f64` WAT/WASM kernel (`packages/sim/src/transit/wasm/transit-kernel.wat`) and integrated it transparently into both pure-numeric hot loops in `packages/sim/src/transit/`:

1. **WAT/WASM kernel & build tooling (`packages/sim/src/transit/wasm/`):**
   - `transit-kernel.wat` (`3,104 B` compiled `.wasm`, 3 linear memory pages = `196,608 B`, `TRANSIT_WASM_MAX_ITEMS = 1024`, zero host imports):
     - Exact `@arcward/core` `deltaPosS` & `floorMod` across ring seam wraps (`ts0 = 0 / tiles - 1`).
     - Overflow-safe `$hypot3`, `pi/12`-reduced degree-17 Horner odd Taylor `$atan2` (`< 1e-12` error), `$wrapAngle`, `$smootherstep`, `$smootherstepDeriv`.
     - `scanStations`: evaluates 3D distances to both `surfacePos` & `vaultPos`, tracks nearest station `(bestIdx, bestDist)`, and computes per-station discovery unlock flags (`1` surface/rim proximity, `2` undercroft breach) across up to `1,024` stations.
     - `evalRideSamples`: evaluates compressed ride position (`ts0, s, u, h`), camera look (`yaw, pitch`), `dsDerivScale`/`duDerivScale`, physical carriage speed (`computePhysicalCarriageSpeedMps`), and `effectiveG` (`effectiveGravityG`) for either a single ride tick (`count = 0`, zero allocs) or an SoA batch of `<= 1,024` fractions (`count > 0`).
   - `build.ts` + `bytes.ts` (`TRANSIT_KERNEL_WASM_B64`): verified byte-identical (`Buffer.compare === 0`) via `wat2wasm` (`node src/transit/wasm/build.ts --check`).
   - `index.ts`: `B64_LUT` decoder, runtime cache (`setForceTransitTsFallback`, `isTransitWasmActive`), `<= 1e12` coordinate range guards, and automatic TS fallback for non-finite/extreme (`1e307`) coords or `count > 1024`.

2. **Wired production callers (`packages/sim/src/transit/{kinematics,state}.ts`):**
   - `state.ts`: `discoverNearbyStations` routes station scanning through `scanStationsWasmInto` (with zero-copy `unlockFlags` reading) and `stepTransit` routes active ride kinematics + physical carriage speed + `effectiveG` through `evalRideStepWasmInto`, both falling back automatically to TS when disabled or out of range.
   - `kinematics.ts`: `sampleCompressedRidePose` calls `evalRideStepWasmInto` (`sampleCompressedRidePoseTs` fallback), and exported `sampleCompressedRideTrajectory` (`sampleCompressedRideTrajectoryTs` fallback) evaluates SoA batches cleanly with zero allocations.

3. **Parity, fallback & Rule-9 tests (`packages/sim/src/transit/wasm/wasm.test.ts`):**
   - Verified `3,104 B <= 4,096 B`, `WebAssembly.validate`, `imports === []`, `wat2wasm` byte-compare (`build.ts --check`), `< 1e-10` parity against pure TS across seam-crossing hops, rim-express/tube/cross-ring legs, all 3 station kinds, `stepTransit`, and `> 1024` fallback.

## Measurements (`measureBudget`, `src/transit/`)

- `sampleTrajectory(512)`: `wasm=0.0543 ms` (`ts=0.0733 ms` norm, **`4.83x` raw speedup**, Rule-9 10x ceiling `< 1.5 ms` PASS).
- `discoverNearbyStations(512)`: `wasm=0.0687 ms` vs `ts=0.1380 ms` (**`2.01x` raw speedup**, Rule-9 10x ceiling `< 1.5 ms` PASS).
- `transit.test.ts` budgets: `dormantTick=0.000131 ms/tick`, `activeRideTick=0.003506 ms/tick`.

## Verification

- `node packages/sim/src/transit/wasm/build.ts --check` (`3,104 B <= 4,096 B`) PASS.
- `pnpm exec biome check --write packages/sim/src/transit docs/log/2026-12-09-perf-wasm-sim-transit-kernel.md` PASS.
- `pnpm --filter @arcward/sim typecheck` PASS.
- `pnpm --filter @arcward/sim exec vitest run src/transit/` (`2/2` files, `16/16` tests) PASS.
- `node tools/check/src/cli.ts` (`layers`, `imports`, `determinism`, `task files`, `wgsl`, `lockfile`, `decisions`, `models`, `perf-now`, `exports`, `wasm-budget`, `no-innerhtml`, `no-aw-ui-hidden`, `content-manifest`) PASS.
