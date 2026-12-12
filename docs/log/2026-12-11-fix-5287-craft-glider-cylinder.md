# 2026-12-11 — #5287 Suit/Glider flare yield, Glider base FOV, and closed-cylinder craftAxisClearanceM

- **Issue:** #5287
- **PR:** #5288 (`antigravity/fix-5287-craft-glider-cylinder`)
- **Author:** `[antigravity gemini-flash-next]` (`player-controller`)

## Root Causes & Fixes

1. **Suit dash hijacking active MV2 Glider on Space flare (`packages/sim/src/craft/system.ts`):**
   - **Cause:** `player` (`order: 110`) and `water` (`order: 50`) both yield when `isGliderControllingView(world)` is active, whereas `craft` (`order: 120`) never checked `isGliderControllingView(world)`. While gliding with `state.tier === 'suit'`, `playerState.grounded` stayed frozen at `false` with stale pre-glide velocity, causing `craft/system.ts` to keep arming `rt.wasAirborne = true` and overwrite `state.vel*` from frozen `playerState`. Once passive capacitor recharge reached `boostMinEnergy` (`0.35`), tapping `Space` to flare the glider caused `craft` to ignite a Suit dash from stale pre-glide velocity, claiming `setCraftControllingView(world, true)` and killing the active glider.
   - **Fix:** When `!rt.suitDashActive && state.tier === 'suit' && isGliderControllingView(world)`, `craft/system.ts` now yields launch (`!gliderActive`), keeps `rt.wasAirborne = false`, continues passive airborne capacitor regeneration, and mirrors live `getGliderState(world)` kinematics (`pos`, `velS/U/H`, `grounded: false`) into `CraftState`.

2. **MV2 Glider overwriting custom `getBaseFovRad(world)` (`packages/sim/src/thermals/system.ts`):**
   - **Cause:** `thermals/system.ts` hardcoded `DEFAULT_FOV_RAD` across `resetGlideFovIfNeeded`, deploy/active `stepDynamicFov`, and ring switches instead of `getBaseFovRad(world)` (unlike `player`, `fly`, and `craft`).
   - **Fix:** Replaced hardcoded `DEFAULT_FOV_RAD` with `getBaseFovRad(world)` across all 4 locations in `thermals/system.ts`.

3. **Closed O'Neill cylinder `craftAxisClearanceM(ring)` truncation & WASM/TS parity (`packages/sim/src/craft/`):**
   - **Cause:** On closed cylinders (`cylinderPresets.closedCylinder` / `bandedCylinder`, `ends: 'caps'`, `R ≈ 3,259.5 m`), `craftAxisClearanceM(ring)` is `≈ 97.785 m` (`maxH ≈ 3,161.7 m`, above the `0.85 * R ≈ 2,770.6 m` ceiling), yet `craft/wasm.ts`, `craft/wasm/live.ts`, both WAT/WASM kernels (`craft-kernel.wat`, `live-kernel.wat`), `craft/step.ts` (`evalAccel`), and `craft/state.ts` (`refreshMountTelemetry`) hardcoded `MIN_AXIS_CLEARANCE_M` (`1,000 m`), prematurely capping altitude at `~2,259.5 m` and diverging from `stepCraftTs`.
   - **Fix:** Wired `axisClearanceM = craftAxisClearanceM(ring)` into `step.ts` (`evalAccel`), `state.ts` (`refreshMountTelemetry`), `wasm.ts` (`f64[74]`), `wasm/live.ts` (`f64[74]`, `pkEnds` cache check, `rEff0` / `computeAheadPos`), and `$g_axisFloor` (`i32.const 592`) in both `craft-kernel.wat` and `live-kernel.wat`, then rebuilt and verified both `.wasm` binaries.

## Verification

- **WASM build & budget verification (`--check` passed):**
  - `craft-kernel.wasm`: `3,726` bytes (`<= 4,096 B`), `bytes.ts` matches `craft-kernel.wat`.
  - `live-kernel.wasm`: `4,019` bytes (`<= 4,096 B`), `live-bytes.ts` matches `live-kernel.wat`.
- **Targeted `craft` + `thermals` regression tests (`vitest run --project node`):**
  - `src/craft/physics.test.ts` (`4`), `src/craft/step.test.ts` (`13`), `src/craft/guards.test.ts` (`10`), `src/craft/system.test.ts` (`15`), `src/craft/wasm.test.ts` (`6` incl. `closedCylinder` batch WASM vs TS parity), `src/craft/wasm/live.test.ts` (`4` incl. `bandedCylinder` live WASM vs `stepCraftTs` 30-tick parity `< 1e-8`), `src/thermals/thermals.test.ts` (`19`), `src/thermals/traversal-feel-craft-glider.test.ts` (`6` incl. Suit flare non-hijack, custom `95°` base FOV preservation, dive touchdown -> Suit dash recovery, and fly yield FOV restore) — all passed (`77/77`).
- **Off-GPU full workspace check (`pnpm check --strict --browser=none`):** run on final commit SHA before marking PR #5288 ready for Part-1 review.
