# `perf-sim-fauna-wasm`: WAT/WASM Flocking, Boid & Behavior Steering Kernel (#1540)

- **Agent:** Antigravity (`gemini-flash-next`, `@render-trees`)
- **Date:** 2026-12-09
- **Issue:** #1540 (`Closes #1540`)
- **Base:** `origin/main@676aec10`

## Summary

Implemented a compact, zero-import synchronous WAT/WASM steering kernel (`packages/sim/src/fauna/wasm/fauna-kernel.wat` -> `2,518 B <= 4,096 B`) and wired it behind `stepCreaturesInPlace` in `packages/sim/src/fauna/steering.ts`, keeping `stepCreaturesInPlaceTs` as the shared pure-TS reference and automatic fallback on runtimes without synchronous `WebAssembly.Module` compilation (`workerd`):

1. **Zero-import WASM kernel (`fauna-kernel.wat`):**
   - Pass 1: exact `f64` ring-wrapped `deltaPosS` projection around `playerPos`, `f32` relative coordinate truncation matching JS `Float32Array`, and `16×16` (`50 m` cell) toroidal bucket binning (`gridHead`/`gridNext`).
   - Pass 2: `3×3` bucket neighbor boid separation/alignment/cohesion accumulation, ring-wrapped herd home-anchor tethering, circadian diurnal/nocturnal roosting, calm-observer curiosity, startled scatter/burrow state machine, smooth velocity blending/clamping, `writeNormalizedTileS` wrap guard (`[0, 64)` Float32 safe), and `[-maxU, +maxU]` boundary bounce.
   - Single-page `64 KiB` fixed linear memory (`0` imports, `0` per-tick heap allocations, native `.set()` TypedArray copies).
2. **Bit-exact (`0-ULP`) differential parity:** Verified identical outputs across `ts0`, `s`, `u`, `h`, `velS`, `velU`, `velH`, `yawRad`, `gaitPhase`, and `behaviorId` over 24 multi-behavior ticks (calm curious approach, fleeing scatter, roosting) across full 192 creatures including `ts0 = 0 / tiles - 1` seam wrap and invalid-species sentinels.

## Files Changed

- `packages/sim/src/fauna/wasm/fauna-kernel.wat` — hand-written WAT kernel.
- `packages/sim/src/fauna/wasm/fauna-kernel.wasm` — compiled `2,518 B` Wasm binary (`0` imports).
- `packages/sim/src/fauna/wasm/bytes.ts` — base64-encoded static module bytes.
- `packages/sim/src/fauna/wasm/build.ts` — `wat2wasm` build & `--check` verifier enforcing the `4,096 B` cap.
- `packages/sim/src/fauna/wasm/index.ts` — synchronous `WebAssembly.Module` loader with runtime graceful fallback.
- `packages/sim/src/fauna/wasm/wasm.test.ts` — module validation, `0-ULP` 192-creature differential parity, and `@arcward/perfkit` `measureBudget` tests (`0` raw `performance.now()`).
- `packages/sim/src/fauna/steering.ts` — wired `stepCreaturesInPlace` to the WASM kernel with shared `advanceHerdsInPlace` + vertical conformance/terrain cache and exported `stepCreaturesInPlaceTs`.

## Verification & Measurements (`antigravity/perf-sim-fauna-wasm`)

- `node packages/sim/src/fauna/wasm/build.ts --check`: **`fauna-kernel.wasm: 2518 bytes (<= 4096)`**, matches `.wat` and `bytes.ts`.
- `pnpm exec biome check --write packages/sim/src/fauna/`: `Checked 9 files in 52ms. No fixes applied.`
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`.
- `pnpm exec turbo typecheck lint --affected`: `4/4` successful (`1.217s`; `@arcward/sim` 171 files + `@arcward/web` 296 files lint + tsc PASS).
- `pnpm --filter @arcward/sim exec vitest run src/fauna/wasm/wasm.test.ts src/fauna/fauna.test.ts`: **`2/2` files (`13/13` tests) PASS** (`8.05s`):
  - `[sim-fauna-wasm] stepCreatures(192): wasm=0.0747 ms/tick vs ts=0.0921 ms/tick (1.23x, factor=1.00)` (budget `0.40 ms/tick`, Rule-9 10x limit `4.0 ms`).
  - Isolated run (`vitest run -t "meets the"`): `wasm=0.0855 ms/tick vs ts=0.1023 ms/tick (1.20x, factor=1.00)`.
  - `[sim-fauna] creatures=130 tick=0.3674 ms` (`fauna.test.ts` `10/10` PASS).
- `pnpm --filter @arcward/sim exec vitest run --project=node`: **`38 passed | 1 skipped (39)` (`311 passed | 1 skipped (312)` tests) PASS** in `9.25s`. (The `1` skipped test is pre-existing `src/water/capture.test.ts`.)
- `pnpm --filter @arcward/web build`: PASS (`1.10s`).
