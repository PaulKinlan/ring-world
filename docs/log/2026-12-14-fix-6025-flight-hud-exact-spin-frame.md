# Log: Align Flight Deck and Spin Horizon HUDs with the exact rotating frame (#6025)

**Date:** 2026-12-14  
**Issue:** #6025 (`bug`, `found`, `size-M`)  
**Branch:** `antigravity/fix-6025-flight-hud-exact-spin-frame`  
**Agent:** `[antigravity gemini-4-hydrogen]` (`render-terrain`)

## Root cause

1. **`apps/web/src/flight-deck/telemetry.ts` (`computeFlightDeckTelemetry`):**
   - Only closed O'Neill cylinders (`isClosedCylinderPhysics`) routed through `@arcward/sim`'s shared rotating-frame helpers (`effectiveGravityAt`, `coriolisAcceleration`).
   - Open rings (`ends !== 'caps'`) used a simplified rim-only branch that ignored altitude `R - h` (leaving gravity at `1.0 g` even at `R/2`) and omitted the `v_s^2 / r_eff` and `(v_s * v_h) / r_eff` curvature terms.
   - Zero-spin specs (`spinMps: 0, gravityG: 0`) were clamped up to `1 g` by `safeGravityG`/`safeSpinMps`.
2. **`apps/web/src/spin-horizon/telemetry.ts` (`resolveHorizonPreset`, `sampleSpinHorizon`):**
   - `resolveHorizonPreset` clamped zero-spin `gravityG` up to `0.05 g` instead of allowing `0 g` and ignored explicit `spec.spinMps`.
   - `sampleSpinHorizon` computed `(v_spin + v_s)^2 / (R * g_0)` at rim datum `R` without altitude `h`, added a spurious `+ omega * velU * 0.5` term despite axial velocity `u` being parallel to the spin axis (`aU = 0`), and omitted `(v_s * v_h) / r_eff`.
   - `apps/web/src/spin-horizon/boot.ts` read `app.readLiveView()` / `app.readCurrentView()` without passing `pos` / `prevPos` into `sampleSpinHorizon`, and neither `flight-deck/boot.ts` nor `spin-horizon/boot.ts` consumed live `spinMps`/`gravityG` updates carried on `app.sim.on('view')`.

## Changes (`apps/web/src/flight-deck/**`, `apps/web/src/spin-horizon/**`)

- **`flight-deck/telemetry.ts`:** Replaced split rim vs cylinder math with unified allocation-free `effectiveGravityAt` + `coriolisAccelerationInto` across all rings and cylinders (`isZeroSpinRing` / `0 g` safe, `scaleHeightM` zero-g guarded), while retaining geometry-only `isClosedCylinderPhysics` (`ends === 'caps'`) gating for `isCylinder`, `cylinderAxisRadiusM`, `microgravityZone`, and `inMicrogravity`.
- **`spin-horizon/telemetry.ts`:** Removed the `0.05 g` floor on stopped rings and removed the bogus `omega * velU * 0.5` term; wired `effectiveGravityAt`, `cylinderRimSpeedMps`, `cylinderAngularVelocityRadS`, and `coriolisAccelerationInto` using live `pos` / `prevPos` altitude and velocity when unmounted.
- **`flight-deck/boot.ts` & `spin-horizon/boot.ts`:** Track live `spinMps` / `gravityG` from `app.sim.on('view')` (resetting cleanly on `onRingChange`), and pass `pos` + `prevPos` from `readLiveView()` / `readCurrentView()` in `spin-horizon/boot.ts`.
- **Tests:** Added `#6025` regression tests in `flight-deck.test.ts` and `spin-horizon/telemetry.test.ts` comparing purely axial flight, open rings at `h = R/2` (static & moving), zero-spin rings, and live boot pose/spin tracking directly against `@arcward/core` `rotatingFrameAcceleration`.

## Verification

- `pnpm --filter @arcward/web exec biome check --write src/flight-deck/ src/spin-horizon/`: `9` files checked, `0` errors.
- `pnpm --filter @arcward/web exec vitest run --project node src/flight-deck/flight-deck.test.ts src/spin-horizon/telemetry.test.ts src/world-screens/cockpit/cockpit.test.ts`: `3/3` test files, `20/20` tests passed (`computeFlightDeckTelemetry=0.00192 ms/call`, `sampleSpinHorizon=0.00097 ms/call`, both well within `0.050 ms/call` budget).
- Off-GPU strict check (`CI=true pnpm install --prefer-offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`) recorded on Draft PR comment; Chromium browser verification (`flight-deck.browser.test.ts` + full `pnpm check --strict`) queued on `[chromium-slot]`.
