# 2026-12-10 — `packages/sim/src/cylinder-physics`: Float64 overflow guards, zero-alloc `coriolisAccelerationInto` & nullish/array hardening

- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-sim-cylinder-physics-overflow-nullish-polish`
- **Scope:** `packages/sim/src/cylinder-physics/{physics.ts,public.ts,physics.test.ts}`

## What changed
1. **Float64 overflow protection across all rotating-cylinder formulas (`physics.ts`):**
   - Guarded `surfaceGravityMps2` against `gravityG * CYLINDER_G0_MPS2` overflow (`1e308`) and rejected arrays.
   - Guarded `cylinderRimSpeedMps` against `g0 * spec.radiusM` overflow (`radiusM = 1e308`) using `Math.sqrt(g0) * Math.sqrt(spec.radiusM)` fallback while keeping exact `Math.sqrt(g0 * spec.radiusM)` on normal radii.
   - Bounded `spinRatio` inside `effectiveGravityAt` (`[-1e6, 1e6]`) and checked finiteness so extreme spinward speed (`vs = 1e200`) never overflows to `+Infinity`.
   - Guarded `axialMicrogravityState` `weightShiftAt10Mps` against tiny `spinMps = 1e-200` overflow and guarded `omega`/`couplingRadS` finiteness.
2. **Zero-allocation `coriolisAccelerationInto` & nullish guards (`physics.ts`, `public.ts`):**
   - Exported `MutableCylinderAcceleration` and zero-allocation `coriolisAccelerationInto(spec, vel, out, options?)` (delegated to by `coriolisAcceleration`).
   - Guarded nullish/non-object `vel`, `out`, `options`, and array `spec` across `isClosedCylinderPhysics`, `cylinderRimSpeedMps`, `coriolisAcceleration`, `coriolisAccelerationInto`, and `axialMicrogravityState`.
3. **Regression tests (`physics.test.ts`):**
   - Added unit coverage for nullish/array specs, nullish `vel`/`out`/`options`, exact parity of `coriolisAccelerationInto`, and finite outputs under extreme `radiusM = 1e308`, `gravityG = 1e308`, `vs = 1e200`, `vh = 1e308`, and tiny `spinMps = 1e-200`.

## Verification & measurements
- `./node_modules/.bin/biome check packages/sim/src/cylinder-physics/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root packages/sim --project node src/cylinder-physics/`: **2/2 files, 10/10 PASS** (`combined eval = 0.0838 us/eval` vs `< 1 us/eval` real budget)
- `node tools/check/src/cli.ts`: **17/17 PASS**
