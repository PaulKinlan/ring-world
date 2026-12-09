# Log: `@arcward/sim` O'Neill Cylinder Physics WAT/WASM Kernel (`cylinder-kernel.wasm`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`worldgen-terrain`)
- **Date:** 2026-12-09
- **Task:** Refs #736 — zero-import WAT/WASM kernel accelerating `@arcward/sim` O'Neill cylinder radial centrifugal gravity, Coriolis deflection, axial microgravity telemetry, and multi-body batched queries (`cylinder-physics/physics.ts`)
- **Branch:** `antigravity/perf-wasm-sim-cylinder-physics-kernel`

## What Was Done

1. **Hand-written zero-import WAT kernel ([`cylinder-kernel.wat`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/sim/src/cylinder-physics/wasm/cylinder-kernel.wat) -> [`cylinder-kernel.wasm`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/sim/src/cylinder-physics/wasm/cylinder-kernel.wasm), `1,986 B <= 4,096 B`):**
   - Zero WASM imports (`WebAssembly.Module.imports(mod).length === 0`) and fixed 1-page (`65,536 B`) static linear memory (`0` `memory.grow`).
   - Exact IEEE-754 parity helpers (`$cleanZero`, `$finiteOrZero`, `$nonNegFinite`, `$clamp01`) handling `-0 -> 0`, `NaN`, and `±Infinity` identically to JS.
   - Exports scalar entrypoints (`cylinderRimSpeed`, `cylinderAngularVelocity`, `effectiveGravityAt`, `coriolisAcceleration`, `evalAxialMicrogravity`) and 512-element chunked batch entrypoints (`evalEffectiveGravityBatch`, `evalCoriolisBatch`, `evalMicrogravityBatch`).
2. **Build & Runtime ([`build.ts`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/sim/src/cylinder-physics/wasm/build.ts), [`bytes.ts`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/sim/src/cylinder-physics/wasm/bytes.ts), [`runtime.ts`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/sim/src/cylinder-physics/wasm/runtime.ts)):**
   - Pure-JS `B64_LUT` `atob`-free decoder (`decodeBase64NoAtob`) and automatic pure-TS fallback when `WebAssembly` is unavailable.
3. **Wiring & Tests ([`physics.ts`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/sim/src/cylinder-physics/physics.ts), [`wasm.test.ts`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/sim/src/cylinder-physics/wasm/wasm.test.ts)):**
   - Wired scalar functions in `physics.ts` cleanly with automatic pure-TS fallback and preserved `< 1 us/eval` hot-tick scalar budget (`0.1369 us/eval`).
   - Added bit-exact (`Object.is`) parity checks across open rings, `islandThree` / `islandThreeBanded` / `rama`, `h -> R`, Coriolis, `-0`, `NaN`/`±Infinity`, `atob = undefined`, and 1,280-body multi-chunk batches (`@arcward/perfkit` `measureBudget`, `0` raw `performance.now()`, no relative ratio assertions).

## Verification

- `node packages/sim/src/cylinder-physics/wasm/build.ts --check`: PASS (`1,986 B <= 4,096 B`).
- `pnpm --filter @arcward/sim exec vitest run --project node src/cylinder-physics/`: PASS (`3/3` files, `13/13` tests).
  - `batch(1280)`: WASM `0.0193 ms` vs TS `0.0717 ms` (`3.71x`, `factor=1.00`, Rule-9 budget `<= 0.5 ms` / `10x` CI cap `5.0 ms`).
  - `physics.test.ts` scalar combined eval: `0.1369 us/eval` (`1.369 ms / 10k`, `factor=1.00`).
- `pnpm exec biome check packages/sim/src/cylinder-physics/`: PASS (`8` files).
- `pnpm --filter @arcward/sim run typecheck`: PASS.
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/web run build`: PASS (`1,464` modules, `837 ms`).
