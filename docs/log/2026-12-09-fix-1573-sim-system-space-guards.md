# 2026-12-09 — `fix-1573-sim-system-space-guards` (`sim/system-space` gate proximity fix, cross-ring/flag-disable teardown & non-finite orbit guards)

**Tool / Model:** Antigravity (Gemini 4 Neon)  
**Issue:** #1573  
**Branch:** `antigravity/fix-1573-sim-system-space-guards`

## What changed

1. **Fixed De Morgan `&&` bug in `requestInterRingJump()` (`packages/sim/src/system-space/state.ts`):** Changed `rt.nearestHit.port?.id !== gatePort.id && rt.nearestHit.distM > SYSTEM_SPACE_LAUNCH_ENGAGE_RANGE_M` to `||` so on-ring jump requests require being within engage range of a Builders' Gate-equipped port (rejecting 50,000+ km floor jumps and non-gate ports).
2. **Cross-ring & flag-disable orbital teardown (`packages/sim/src/system-space/state.ts`, `system.ts`):**
   - Guarded `getSystemSpaceState(world)` with `rt.lastRing === world.ring`.
   - Synced ring metadata before phase checks in `beginRimLaunch()` and `beginReturnEntry()`.
   - Added `resetSystemSpaceToSurface()` + `clearOrbitalControls()` + saved `view.mode` tracking so ring switches, `?flags=system-space` removal, `world.ring === null`, `abortSystemSpaceToSurface()`, and `!port` fallbacks cleanly restore `world.view.mode`, zero `orbitalControls`, and reset `snapshot.phase`/`inOrbitalSpace`/`trajectoryCount`/`jumpRequestCount` (with 0-alloc `peekSystemSpaceRuntime` on dormant worlds).
3. **Non-finite orbit math guards (`packages/sim/src/system-space/orbit.ts`):** Guarded `smootherstep01(NaN)`, non-finite `clockTimeS`/`phase`/`tiltRad`/`radiusM`/`circumferenceM`/`spinMps`, and non-finite `pos`/`starPos` inputs across `updateRingStarFrame`, `updateShadowPlatesInto`, `ringPosToStarPosVelInto`, and `starPosToRingPosInto`.
4. **Regression tests (`packages/sim/src/system-space/system-space.test.ts`):** Verified distant & non-gate `requestInterRingJump` rejection, cross-ring & flag-disable orbital state/view-mode teardown, `abortSystemSpaceToSurface` view-mode restoration, and finite outputs across non-finite orbit inputs.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`)
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/sim typecheck`: PASS
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/sim lint`: PASS (`171` files, `0` issues)
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/sim exec vitest run src/system-space/system-space.test.ts`: PASS (`1/1` file, `6/6` tests; `idle = 0.0248 us/tick` vs `5 us`, `active = 1.074 us/tick` vs `150 us`)
