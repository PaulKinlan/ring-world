# 2026-12-09 — Harden `@arcward/sim` craft WASM, physics, step, state & system guards

- **Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/fix-sim-craft-guards`
- **Scope (11 files, strictly leaving `packages/sim/src/craft/chord/**` and `packages/sim/src/craft/wasm/*` binaries untouched; zero `packages/core` or lockfile edits):**
  - `packages/sim/src/craft/control.ts`
  - `packages/sim/src/craft/physics.ts`
  - `packages/sim/src/craft/state.ts`
  - `packages/sim/src/craft/step.ts`
  - `packages/sim/src/craft/system.ts`
  - `packages/sim/src/craft/wasm.ts`
  - `packages/sim/src/craft/physics.test.ts`
  - `packages/sim/src/craft/step.test.ts`
  - `packages/sim/src/craft/system.test.ts`
  - `packages/sim/src/craft/wasm.test.ts`
  - `docs/log/2026-12-09-fix-sim-craft-guards.md`

## What changed

- **`wasm.ts`**:
  - Added detached `exp.mem.buffer` TypedArray view refresh (`cachedBuffer !== buf`) in `getKernel()`.
  - Validated nullish `state`/`state.pos`/`aux`/`ring`/`controls`/`tuning`, finite `dtS > 0`, subnormal `C / TILE_BASE_M > 0`, and i32-safe integer `ticks` (`1..0x7fffffff`, closing `ticks | 0` silent truncation/wrap on `NaN` or `>= 2**31`).
  - Wrapped `exp.stepCraftTicks()` in `try/catch` returning `false` for clean TS fallback.
- **`physics.ts`**:
  - Guarded nullish `ring` across `safeGravityG`, `ringGravityMps2`, `ringOmegaRadS`, `craftAirThicknessM`, and `airDensityAt`, plus nullish `out` in `rotatingFrameAccel`.
- **`step.ts`**:
  - Guarded nullish `state`/`state.pos`/`pos`/`ring`/`controls`/`tuning` and unknown `state.tier` across `resetCraftAux`, `isFinitePos`, `sanitisePos`, `createCraftState`, `sampleCraftSupport`, `stepCraftTs`, `stepCraft`, `stepCraftTrajectoryTs`, and `stepCraftTrajectory`.
  - Isolated throwing `ground.heightAt()`, `ground.sweepCapsule()`, and `water.waterAt()` providers plus nullish `sample`/`hit` returns, and guarded `altAglM` subtraction finiteness.
- **`control.ts`, `state.ts`, `system.ts`**:
  - Guarded nullish `world`/`flags`/`view`/`view.pos`/`input`/`input.cur`/`input.prev` and invalid tiers in `mountCraft`/`setCraftTier`.
  - Isolated throwing `ground.heightAt()`, `water.waterAt()`, and `obs.event()` calls (always finalizing `endSuitDash` / `prevBoostActive` state before telemetry).

## Verification

- `pnpm exec biome check packages/sim/src/craft/{control,physics,state,step,system,wasm,physics.test,step.test,system.test,wasm.test}.ts`: **PASS** (`10` files, `0` issues).
- `pnpm --filter @arcward/sim exec tsc -p tsconfig.json --noEmit`: **PASS**.
- `node tools/check/src/cli.ts`: **PASS**.
- `pnpm --filter @arcward/sim exec vitest run --project node src/craft/physics.test.ts src/craft/step.test.ts src/craft/system.test.ts src/craft/wasm.test.ts`: **4/4 files, 34/34 tests PASS** (`1.21 s`):
  - `[sim/craft-wasm]` `16-substep ship`: `WASM=0.499us vs TS=1.327us (2.66x)` | `600-tick ship`: `WASM=0.021ms vs TS=0.559ms (26.89x)` | `600-tick flycycle`: `WASM=0.018ms vs TS=0.503ms (28.12x)`.
  - `[sim-craft-bridge]` `stepWorld (reducedMotion + boost)`: `flycycle=10.27 us/tick, ship=6.97 us/tick` (craft budget `100 us`).
  - `stepCraft` mean: `flycycle=1.21 us, ship=0.84 us` (budget `100 us`).
