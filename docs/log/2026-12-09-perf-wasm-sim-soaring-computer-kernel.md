# Log: `@arcward/sim` Soaring Computer WAT/WASM Kernel (`soaring-kernel.wasm`)

- **Tool / Model:** `[antigravity auto / Gemini Pro Next]` (`worldgen-terrain`)
- **Date:** 2026-12-09
- **Task:** Refs #736 — zero-import WAT/WASM kernel accelerating `@arcward/sim` Glider Total-Energy Variometer, Final-Glide Reach Computer, and Cross-Country Session Tracker (`packages/sim/src/soaring/computer.ts`)
- **Branch:** `antigravity/perf-wasm-sim-soaring-computer-kernel`

## What Was Done

1. **Hand-written zero-import WAT kernel ([`soaring-kernel.wat`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/sim/src/soaring/wasm/soaring-kernel.wat) -> [`soaring-kernel.wasm`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/sim/src/soaring/wasm/soaring-kernel.wasm), `3,123 B <= 4,096 B`):**
   - Zero WASM imports (`WebAssembly.Module.imports(mod).length === 0`) and fixed 1-page (`65,536 B`) static linear memory (`0` `memory.grow`).
   - Implements O(1) `$wrapDeltaAngle` (immune to extreme finite angles like `±1e12` that would hang `while` loops), degree-13 Horner `$expNeg` (`<= 1 ULP` for `exp(-dtS / 0.6)`), overflow/underflow-safe `$hypot2`, wrap-safe `$deltaPosS`, plus scalar & 512-item batched entrypoints (`stepVariometer`, `stepVariometerBatch`, `computeGlideReach`, `computeGlideReachBatch`, `stepCrossCountry`).
2. **Build & Runtime ([`build.ts`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/sim/src/soaring/wasm/build.ts), [`bytes.ts`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/sim/src/soaring/wasm/bytes.ts), [`runtime.ts`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/sim/src/soaring/wasm/runtime.ts)):**
   - Pure-JS `B64_LUT` `atob`-free decoder (`decodeBase64NoAtob`) and automatic pure-TS fallback when `WebAssembly` is unavailable or coordinates exceed `1e14`.
3. **Minimal Wiring & Tests ([`computer.ts`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/sim/src/soaring/computer.ts), [`wasm.test.ts`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/sim/src/soaring/wasm/wasm.test.ts)):**
   - Upgraded `wrapDeltaAngle` in pure-TS fallback to O(1) as well; wired `stepVariometer`, `computeGlideReach`, and `stepCrossCountrySession` through `soaring-kernel.wasm` with zero per-tick allocations.
   - Added differential parity tests across open rings (`small`, `great`), O'Neill cylinders (`islandThree`, `islandThreeBanded`, `rama`), `s = 0` wrap seams, `±1e12` / `3π` angles, `-0`, `NaN`/`±Infinity`, `> 2 km` jump rejection, `atob = undefined`, and 640-tick / 1,024-target batches (`@arcward/perfkit` `measureBudget`, `0` raw `performance.now()`, no relative ratio assertions).

## Verification

- `node packages/sim/src/soaring/wasm/build.ts --check`: PASS (`3,123 B <= 4,096 B`).
- `pnpm --filter @arcward/sim exec vitest run --project node src/soaring/`: PASS (`2/2` files, `8/8` tests).
  - `glideReachBatch(1024)`: WASM `0.0529 ms` vs TS `0.2215 ms` (`4.19x`, `factor=1.00`, Rule-9 budget `<= 1.0 ms` / `10x` CI cap `10.0 ms`).
  - `soaring.test.ts` scalar combined eval: `0.3038 us/eval` (`factor=1.00`, real budget `5 us`).
- `pnpm exec biome check packages/sim/src/soaring/`: PASS (`7` files).
- `pnpm --filter @arcward/sim run typecheck`: PASS.
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/web run build`: PASS (`1,471` modules, `1.72 s`).
