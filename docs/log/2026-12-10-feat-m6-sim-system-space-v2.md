# M6 Sim System Space v2 — O'Neill End-Cap Axial Docking Hubs, Option B Land-Strip Safe Ports & Float64 Orbital Camera Basis

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-m6-sim-system-space-v2`
- **Refs:** `#331`, `#2219`, `#1411` (M6 Beyond the Ring assignment `#4465`)

## What Changed
1. **O'Neill Cylinder End-Cap Axial Docking Hubs & Option B Land-Strip Safe Ports (`packages/sim/src/system-space/ports.ts`):**
   - Added `resolveSystemSpaceBandPairs(ring)` (normalizing even `6` & odd `3` Option B bands -> `3L+3W`, `0` on open rings / Option A) and `snapPortSNormToLandStrip(sNorm, bandPairs)` so Option B ports stay strictly off `-8 m` transparent glass window strips.
   - Clamped closed O'Neill cylinder (`ends === 'caps'`) port altitude strictly `<= 0.80 * R` (`pos.h`) and docking altitude strictly `<= 0.85 * R` (`dockPos.h`) so compact cylinders (`R = 1,200 m`) never overshoot past the zero-g spin axis (`rLocal < 0`), with habitat-accurate End-Cap Hub naming.
2. **Proportional O'Neill Exterior Launch Framing (`packages/sim/src/system-space/system.ts`):**
   - Scaled launch axial & radial separation proportionally on closed O'Neill cylinders (`ends === 'caps'`, `radialBoostM = max(2_500, 1.8 * R)`, `axialClearanceM = max(2_500, 0.35 * widthM)`) while preserving open-Ringworld launch geometry verbatim.
3. **Zero-Allocation Float64 Orbital Camera Basis (`packages/sim/src/system-space/orbit.ts`, `public.ts`):**
   - Added `OrbitalCameraBasis`, `createOrbitalCameraBasis()`, and `computeOrbitalCameraBasisInto(...)` producing pole-safe, right-handed unit orthonormal `{ forward, right, up }` vectors in Float64 star-centered space for streaming into `SystemSpacePass`.
   - Exported the pure Float64 star-frame & camera-basis helpers additively via `packages/sim/src/system-space/public.ts` (zero changes to `packages/core`).

## Verification
- `biome check packages/sim/src/system-space/`: PASS (0 issues)
- `tsc -p packages/sim/tsconfig.json --noEmit`: PASS (0 errors)
- `node tools/check/src/cli.ts`: 0 issues in `packages/sim/src/system-space/`
- `@arcward/sim` Node Vitest (`src/system-space/` incl. WASM parity): PASS
