# M6 Web System Space v2 — Live Float64 Orbital Flight, Nearest-Port Launch, O'Neill `mirrorDeploy` & Option B Safe Gate Jumps

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-m6-web-system-space-v2`
- **Refs:** `#331`, `#2219`, `#1411` (M6 Beyond the Ring assignment `#4465`)

## What Changed
1. **Nearest-Port / Explicit-Port Launch & Proportional O'Neill Exterior Reveal (`apps/web/src/system-space/boot.ts`):**
   - `launchFromRimPort(portId?)` now launches from explicit `portId`, else the nearest live Rim Launch Port / End-Cap Hub (`nearestRimPortInto`), else `ports[0]`; added `selectPort(portId)`.
   - Scaled launch `axialLift` & `radialOut` proportionally on closed O'Neill cylinders (`ends === 'caps'`), framing the cigar hull, end-cap domes & 45° solar mirrors cleanly.
2. **Live Continuous Float64 Orbital Flight Loop (`boot.ts`, `render-bridge.ts`):**
   - Replaced the post-launch `stopLoop()` freeze with continuous Float64 star-centered orbital kinematics (`setOrbitalControls`, `getOrbitalTelemetry`, and modal/editable/Clean-View-guarded WASD/Space/C/Shift/X/M/Arrow orbital controls cleared on `blur`/return/`stop()`).
   - Streams pole-safe right-handed Float64 `camForward`, `camRight`, `camUp` and `mirrorDeploy` (`render-bridge.ts`) into `SystemSpaceRenderSnapshot` every frame for `@terrain-fix`'s `SystemSpacePass` O'Neill exterior renderer.
   - Smoothly blends `returnToRimPort(portId?)` back to the target port's live rotating dock position from the ship's current orbital position.
3. **O'Neill Option B Safe Inter-Ring Arrival Spawn (`boot.ts`):**
   - Added `computeSafeInterRingSpawn(spec)` normalizing even `6` & odd `3` Option B bands (`3L+3W`) so Builders' Gate arrivals land squarely on Land Strip 1 center (`phase = 0.25`) instead of glass window edges.

## Verification
- `biome check apps/web/src/system-space/`: PASS (0 issues)
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: PASS (0 errors)
- `node tools/check/src/cli.ts`: 0 issues in `apps/web/src/system-space/`
- `@arcward/web` Node Vitest (`src/system-space/` + `src/flags/system-space.test.ts` + `src/bundle-diet.test.ts`): PASS
- `vite build apps/web`: PASS
