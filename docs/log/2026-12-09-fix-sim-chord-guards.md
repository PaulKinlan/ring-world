# 2026-12-09 — Harden `packages/sim/src/craft/chord` guards & WASM fallback

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Scope:** `packages/sim/src/craft/chord/{solver,step,wasm/index,chord.test}.ts` (strictly leaving `wasm/*.wat|*.wasm|bytes.ts` and `craft/{control,physics,state,step,system,wasm}.ts` untouched; 100% disjoint from all open PRs/claims).

## What changed

1. **`packages/sim/src/craft/chord/wasm/index.ts`**:
   - Refreshes `memF64` via getter whenever `exports.mem.buffer` detaches.
2. **`packages/sim/src/craft/chord/solver.ts`**:
   - Guards nullish `base`/`out`/`ring`, subnormal `circumferenceM` (`circumferenceM / TILE_BASE_M <= 0`), and extreme finite `ts0`/`deltaSM` in `offsetPosSInPlace()` and `isValidChordRing()`.
   - Guards non-finite/negative `count` in `createChordArcSamples()` against `RangeError`.
   - Guards non-finite/`<= 0` `R`/`flightTimeS` and scales `dx`/`dy` by `Math.hypot(dx, dy)` in `solveBallisticChord()` so huge displacements cannot overflow `dx*dx + dy*dy`; avoids `angMom^2`/`rMax^3` overflow in `analyticalMinG`.
   - Wraps WASM `kernel.planChord()` inside `try/catch` with finite output verification, falling back cleanly to pure TS on trap/NaN.
3. **`packages/sim/src/craft/chord/step.ts`**:
   - Isolates throwing `ground.heightAt()` in `resolveGroundH()` and `obs.event()` via `safeObsEvent()`.
   - Guards nullish `pos`/`state`/`chord`/`craft`/`plan.launchPos`/`plan.targetPos` and non-finite `flightTimeS <= 0` across `createChordDriveState`, `engageChordDrive`, `abortChordDrive`, `applyChordDriveToCraft`, and `stepChordDrive`.
   - Wraps WASM `kernel.stepCoast(steps)` inside `try/catch` with finite output verification and automatic pure-TS RK2 fallback.

## Checks run

- `node tools/check/src/cli.ts`: PASS.
- `tsc -p packages/sim/tsconfig.json --noEmit`: PASS.
- `biome check packages/sim/src/craft/chord/`: PASS (0 errors).
- Node Vitest `packages/sim/src/craft/chord/{chord,wasm/wasm}.test.ts`: PASS.
