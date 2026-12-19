# 2026-12-19 — Vehicle Polish: Flycycle & Personal Ship 3D Craft + Cockpit/Chase View (#6897)

- **Branch:** `antigravity/polish-6897-craft-vehicles`
- **Issue:** #6897

## Audit Summary (from `main`)

- `tools/models/generate/flycycle.ts` (+ `craft-surfaces.ts`): nose along `+z`, `+x` left, `+y` up (`CRAFT_MODEL_PLACEMENT.flycycle.yawOffsetRad = 0`). Baseline after `#6916`: 14,084 triangles (ceiling 15,000), 8,683 vertices, 132,696 bytes GLB (`flycycle.f8081e4c.glb`), bounds `3.000 x 1.594 x 1.101 m`.
- `tools/models/generate/personal-ship.ts` (+ `craft-surfaces.ts`): nose along `+x`, `-z` starboard, `+y` up (`CRAFT_MODEL_PLACEMENT.ship.yawOffsetRad = -Math.PI / 2`). Baseline after `#6916`: 3,044 triangles (ceiling 15,000), 3,486 vertices, 70,452 bytes GLB (`personal-ship.b0b87e41.glb`), bounds `9.000 x 6.200 x 2.700 m`.
- `apps/web/src/models/chase-flight.ts` & `chase-driver.ts` (`#7206`): 60–120 Hz 3D craft banking/pitching, chase swing, boost pullback, free-look, and chase reticle.
- `apps/web/src/world-screens/cockpit/controller.ts` & `view.ts` (`#7186`): screen-space bottom HUD strip in `'chase'` mode and diegetic 3D HTML-in-canvas console in `'first-person'` mode via `setViewMode()`.

## Planned Changes

1. **3D Craft Geometry & Visual Readability (`tools/models/generate/craft-surfaces.ts`, `flycycle.ts`, `personal-ship.ts`)**
   - Flycycle: sculpted windscreen brow arch, steering stem/fork yoke braces, rider knee bolsters & raised footboard heel guards, forward intake shrouds, and center rear tail stabilizer + recessed tail vent housing (all closed 2-manifold solids inside `MODEL_LIMITS.craft` and existing bounds/materials).
   - Personal Ship: continuous stepped canopy spine/brow collar, sculpted wing-root strake fillets, wingtip accent pods with nav-lamp lenses, deeper recessed twin rear engine shrouds & intake splitters, nose sensor beacon, and landing gear footpads & strut collars (all closed 2-manifold solids preserving `+x` convention, bounds, and 5 material slots).
   - Regenerate `.glb`s, `SOURCE.md`, and `assets/models/manifest.json` deterministically via `pnpm models import`.
2. **Subtle Chase-Cam Banking Roll (`packages/render/src/frame/`, `apps/web/src/models/chase-flight.ts`)**
   - Add optional `roll` parameter to `viewProjection` and `UniformInputs.rollRad`, driving smooth banking-coupled camera roll (~17–18% of full vehicle bank, `0` under `reducedMotion` / dismount / ring change) in `executeRendererFrame`, and expose `cameraRollRad` in `stepChaseFlightPose`.
3. **1st-Person Cockpit Toggle (`V` key) (`apps/web/src/models/craft-view-mode.ts`, `chase-driver.ts`, `world-screens/cockpit/`)**
   - Capture-phase `V` toggle active only while mounted in Flycycle or Personal Ship (respecting editable inputs, modals, Clean View, modifiers, and leaving foot/suit `V` shortcuts untouched).
   - Switches cleanly between Chase View (exterior 3D craft + chase reticle + bottom HUD strip with `V View` hint) and 1st-Person Cockpit View (camera at pilot eye point, exterior chase shell hidden so zero opaque canopy occlusion, diegetic 3D cockpit console activated via `cockpitController.setViewMode('first-person')`), resetting cleanly on dismount, vehicle switch, or ring change.

## Measurements

_Pending final build, model regeneration, and `pnpm check`._
