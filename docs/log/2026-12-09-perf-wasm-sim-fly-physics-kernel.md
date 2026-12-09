# 2026-12-09 — `@arcward/sim/fly` Synchronous Zero-Import WASM Physics Kernel

- **Agent / Model:** Antigravity (`player-controller`, model `auto`)
- **Branch:** `antigravity/perf-wasm-sim-fly-physics-kernel` (`Refs #736`)
- **Owned files:**
  - `packages/sim/src/fly/wasm/fly-kernel.wat`
  - `packages/sim/src/fly/wasm/fly-kernel.wasm`
  - `packages/sim/src/fly/wasm/build.ts`
  - `packages/sim/src/fly/wasm/bytes.ts`
  - `packages/sim/src/fly/wasm/runtime.ts`
  - `packages/sim/src/fly/wasm/wasm.test.ts`
  - `packages/sim/src/fly/fly.ts`
  - `docs/log/2026-12-09-perf-wasm-sim-fly-physics-kernel.md`

## What changed

1. **Hand-written zero-import WAT/WASM kernel (`packages/sim/src/fly/wasm/fly-kernel.wat`):**
   - Compiled via `wat2wasm` (`packages/sim/src/fly/wasm/build.ts`) to **`4,080 bytes`** (`<= 4,096 B` synchronous compilation limit).
   - **Zero WebAssembly imports** (`WebAssembly.Module.imports(mod).length === 0`) and **static 1-page linear memory** (`65,536 B`, `0` `memory.grow`).
   - Implements self-contained deterministic `f64` math:
     - Exact IEEE-754 `$fmod` / `$floorMod` and `$wrapPos_core` matching `packages/sim/src/core/pos.ts` + `@arcward/core` `normalisePos` (including non-64-multiple circumferences and fractional `ts0`).
     - Overflow/underflow-safe `$hypot3`, fdlibm 4-chunk Cody-Waite `$sincos` (`|angle| < 1e9`), fdlibm `LN2`-split degree-13 Horner `$exp` (handling `NaN`, `-Infinity -> 0`, `+Infinity -> +Infinity`), and exact integer / `<= 16`-ULP fractional `$flySpeed_core`.
     - Shared `$compute_target_vel` + `$apply_pos_delta` matching `flyStep` and `flyStepSmooth` guards (non-finite inputs, `maxAxis > 1e100` axis rescaling, `pos` sum overflow, `stopEps` zero-snap).
     - Scalar exports (`flySpeed`, `flyStep`, `flyStepSmooth`) and 512-tick SoA batch trajectory exports (`flyStepTrajectoryBatch`, `flyStepSmoothTrajectoryBatch`) with loop-invariant `baseSpeed`, `alpha`, and `stopEps` hoisted outside the inner tick loop and state held in WASM globals across ticks.

2. **Universal synchronous runtime & transparent fallback (`packages/sim/src/fly/wasm/runtime.ts`):**
   - Pure-JS `B64_LUT` base64 decoder (`decodeFlyKernelBase64`, `atob`-free) + synchronous `new WebAssembly.Module` / `new WebAssembly.Instance`.
   - Automatic fallback to pure TypeScript when `WebAssembly` is unavailable or synchronous compilation is blocked, plus `setForceFlyTsFallback` / `isFlyWasmActive` hooks for parity tests.

3. **Wired `@arcward/sim/fly` (`packages/sim/src/fly/fly.ts`):**
   - Preserved all existing exports and added pure-TS reference exports (`flySpeedTs`, `flyStepTs`, `flyStepSmoothTs`) alongside chunked batch trajectory APIs (`flyStepTrajectoryBatch`, `flyStepTrajectoryBatchTs`, `flyStepSmoothTrajectoryBatch`, `flyStepSmoothTrajectoryBatchTs`).
   - Automatically falls back to pure TS on huge finite angles (`|yaw| >= 1e9 || |pitch| >= 1e9`) or subnormal circumferences (`< 1e-290`).

## Verification & measurements

- `node packages/sim/src/fly/wasm/build.ts --check`: **PASS** (`fly-kernel.wasm: 4080 bytes (<= 4096)`).
- `pnpm exec biome check packages/sim/src/fly/`: **PASS** (`0` warnings, `0` errors).
- `pnpm --filter @arcward/sim exec tsc --noEmit`: **PASS** (`0` errors).
- `pnpm --filter @arcward/sim exec vitest run --project node src/fly/ src/player/traversal-feel.test.ts`: **PASS** (`29/29` tests across `fly.test.ts` `9/9`, `wasm.test.ts` `8/8`, `traversal-feel.test.ts` `12/12`).
- **Parity verified** across all `@arcward/ringspec` ring & closed O'Neill cylinder presets plus non-64-multiple circumferences (`1000 m`, `100.5 m`), `s = 0` wrap seams (`speedLog10 = 0..6`), `-0`, `NaN`/`Infinity`, extreme `1e308` axis/pos/dtS overflow, `|yaw| = 1e12` fallback, `stopEps` snap-to-zero, `atob = undefined`, `WebAssembly = undefined` cold load, and 640-tick multi-chunk trajectories.
- **Performance (`@arcward/perfkit` `measureBudget`, `rounds: 5, warmups: 2, pauseMs: 0`, `runnerFactor = 1.00`, `200 x 512 = 102,400` ticks):**
  - `flyStepTrajectoryBatch`: WASM **`2.96 ms`** (`normalisedMs = 2.96 ms`, `~28.9 ns/tick`, Rule-9 10x CI cap `150 ms` for `15 ms` real budget) vs pure TS **`14.83 ms`** (**`5.02x`** speedup).
  - `flyStepSmoothTrajectoryBatch`: WASM **`4.55 ms`** (`normalisedMs = 4.55 ms`, `~44.4 ns/tick`, Rule-9 10x CI cap `200 ms` for `20 ms` real budget) vs pure TS **`20.51 ms`** (**`4.51x`** speedup).
- `node tools/check/src/cli.ts` & `pnpm --filter @arcward/web build`: verified green before push.
