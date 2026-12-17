# 2026-12-17 — Full 3D vehicle banking/pitching & chase-target flight for Flycycle and Ship (#7184)

- **Branch:** `antigravity/fix-7184-vehicle-banking-flight`
- **Issue:** #7184
- **Decision:** [2026-12-17-vehicle-banking-cockpit-and-autopilot-smoothing.md](../decisions/2026-12-17-vehicle-banking-cockpit-and-autopilot-smoothing.md)

## Root Cause

1. `ModelInstance` in `packages/render/src/models/model.wgsl.ts` only encoded a single `yaw` float (zero `pitch` and zero `roll`), making 3D Flycycle and Personal Ship meshes physically incapable of banking or pitching.
2. `apps/web/src/models/packer.ts`, `apps/web/src/models/boot.ts`, and `apps/web/src/craft/craft-models.ts` pinned the 3D craft rigidly `5.5 m` / `11.0 m` directly ahead of raw `cam.yawRad` with fixed vertical offset and zero chase lag.
3. `packages/sim/src/craft/system.ts` fed raw mouse `view.yaw` and `view.pitch` directly into `stepCraft` every tick with no independent vehicle heading, pitch, or bank-to-turn inertia.

## Changes

- **`@arcward/sim` (`packages/sim/src/craft/attitude.ts`, `state.ts`, `system.ts`, `system.test.ts`):**
  - Added independent `CraftVehicleAttitude` (`headingYawRad`, `pitchRad`, `bankRollRad`, `yawRateRadS`) with coordinated bank-to-turn inertia (`±39°` Flycycle, `±58°` Ship; attenuated under `reducedMotion`), direct `A/D` bank/carve authority, and smooth climb/dive pitch.
  - Wired `CraftSystem` to steer `stepCraft` using the craft's actual `headingYawRad` and `pitchRad` while projecting bank roll into comfort-clamped `state.rollRad` (preserving full TS/WASM kernel parity and `stepCraft` tests).
- **`@arcward/render` (`packages/render/src/models/pass-shared.ts`, `model.wgsl.ts`, `pass-cull.ts`, `pass.ts`, `pass.test.ts`):**
  - Extended `modelRoles` with 3 tail `u32` words (`257..259`: active craft slot, packed `2x16snorm` `(pitch, roll)`, packed `yawOffset`) and added `ModelPass.setCraftAttitude(...)` — zero changes to `@arcward/core` (`MODEL_INSTANCE_STRIDE = 8`), zero changes to `models-cull-pack.wasm`, and zero cost for static scenery instances.
  - Added `modelApplyAttitude` to `PLACE_WGSL` so both lit/prepass vertices + normals AND shadow casters bank and pitch identically across Flycycle (`yawOffset = 0`) and Personal Ship (`yawOffset = -pi/2`).
- **`@arcward/web` (`apps/web/src/craft/chase-flight.ts`, `chase-reticle.ts`, `chase-driver.ts`, `craft-models.ts`, `apps/web/src/models/render-bridge.ts`, `packer.ts`, `mounted-view.ts`, `boot.ts`):**
  - Added 60–120 Hz `stepChaseFlightPose` decoupling 3D craft heading, pitch, and bank roll from mouse look with natural chase-cam lateral swing, boost pullback, true 3D camera-pitch framing, and `Alt` / right-mouse drag free-look.
  - Added feather-light chase-target steering reticle + tilted craft nose chevron (`createChaseReticle`) with full Clean View, HUD z-ladder, `forced-colors`, and `prefers-reduced-motion` compliance.
  - Wired `setCraftAttitude` through `ModelsSender` / `attachModelsRenderBridge` with replay on device recovery and reset on ring change/dismount.
