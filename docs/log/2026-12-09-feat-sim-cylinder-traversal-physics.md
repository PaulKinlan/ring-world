# 2026-12-09 — `#2219` Wire O'Neill Cylinder Interior Physics into Player, Suit & Glider Traversal

- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-sim-cylinder-traversal-physics`
- **Issue:** Refs `#2219` (`#3244` item 1)

## Summary
Wired `effectiveGravityAt` and `coriolisAcceleration` from `packages/sim/src/cylinder-physics/` (`#2505`) into `@arcward/sim`'s walking/jumping (`player/system.ts`), suit mid-air boost (`craft/step.ts`), and glider (`thermals/glide.ts`) controllers — strictly bypassed (`isClosedCylinderPhysics(ring)`) on all open Ringworlds so `/r/` traversal stays 100% bit-exact invariant:

1. **`packages/sim/src/player/system.ts`:**
   - Added `coriolisDriftS` to `PlayerRuntime` (reset on ground contact, swim, teleport, mode switch, and ring change).
   - Inside closed cylinders (`ends === 'caps'`): computes altitude-tapered base gravity `effectiveGravityAt(ring, footH, 0)` (passing `spinwardSpeedMps = 0` so `coriolisAcceleration().ah` is never double-counted), integrates comfort-scaled airborne Coriolis drift (`as * dtS`), and passes `Math.max(1e-4, netDownMps2 / CYLINDER_G0_MPS2)` into `stepCapsule` (keeping `capsule.ts` & its WASM kernel untouched).
2. **`packages/sim/src/craft/step.ts` (Tier 1 Suit mid-air boost):**
   - Inside closed cylinders: replaces raw `1.0x` `rotatingFrameAccel` (which has an `rEff` axis singularity and full `1.0x` Coriolis jerk) with smooth singularity-free `effectiveGravityAt(ring, state.pos.h, 0)` + comfort-scaled `coriolisAcceleration(...)` (`comfortScale = 0.35`), and mirrors the exact value in `updateTelemetry` (`state.effectiveG`).
3. **`packages/sim/src/thermals/glide.ts` (MV2 Glider):**
   - Inside closed cylinders: uses `effectiveGravityAt(ring, state.pos.h, 0)` + comfort-scaled `coriolisAcceleration(...)`, allowing `weightRatio` to taper smoothly all the way to `0` in axial microgravity (instead of clamping at `0.1`) while preserving spinward heavier / anti-spinward lighter `effectiveG` telemetry.
   - Proportional cylinder axis clearance (`Math.min(MIN_AXIS_CLEARANCE_M, Math.max(50, R * 0.03))`, `~98 m` on Island Three) in both `craft/step.ts` and `thermals/glide.ts` so suits and gliders can ascend into the authentic `< 0.05 g` axial microgravity corridor instead of clamping at `1,000 m` (`0.31 g`).
4. **`packages/sim/src/cylinder-physics/traversal-integration.test.ts`:**
   - Verifies open-ring bit-exact invariance, Island Three `~2x` jump apex at `h = R/2`, spinward (`+s`) rise drift & anti-spinward (`-s`) drop lag, smooth suit microgravity near the axis with zero singularity, and glider low-g/0g sink reduction + spinward vs anti-spinward weight shift.

## Verification
- `node tools/check/src/cli.ts`: **PASS** (`14/14` repo checks).
- `biome check` (`4` files): **PASS** (`0` issues).
- `tsc -p packages/sim/tsconfig.json --noEmit`: **PASS** (`0` errors).
- `@arcward/sim` Node Vitest (`src/cylinder-physics`, `src/player`, `src/craft`, `src/thermals`): **17/17 files, 153/153 tests PASS** (`3.08 s`).
