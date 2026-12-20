# 2026-12-19 — Vehicle Polish: Flycycle & Personal Ship 3D Craft + Cockpit/Chase View (#6897)

- **Branch:** `antigravity/polish-6897-craft-vehicles`
- **Issue:** #6897
- **PR:** #7325

## Axis & Placement Convention Check (`+z` vs `+x` against `CRAFT_MODEL_PLACEMENT`)

- **Flycycle (`craft/flycycle`, Lancer):** authored with nose along `+z`, rider's left `+x`, up `+y`, origin at base center (`y = 0`). Matches `ModelPass` native `+z -> +s` directly (`CRAFT_MODEL_PLACEMENT.flycycle.yawOffsetRad = 0`).
- **Personal Ship (`craft/personal-ship`, Swept Delta Cruiser):** authored with nose along `+x`, starboard `-z`, up `+y`, origin at landing-skid base center (`y = 0`). `CRAFT_MODEL_PLACEMENT.ship.yawOffsetRad = -Math.PI / 2` aligns `+x` forward with camera forward and `modelApplyAttitude` rotates pitch/roll cleanly in the ship's nose-forward frame. Both conventions, bounds, mount dimensions, and material slot IDs are preserved unchanged.

## 3D Craft Geometry & Asset Measurements

| Craft | Asset file (before -> after) | GLB bytes (before -> after) | Vertices (before -> after) | LOD0 tris (cap 15,000) | LOD1 tris (cap 4,000) | LOD2 tris (cap 800) | Bounds (m) | Materials (cap 8) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| `craft/flycycle` | `flycycle.f8081e4c.glb` -> `flycycle.c07335a5.glb` | 132,696 -> 138,308 (+5,612) | 8,683 -> 9,053 (+370) | 14,084 -> 14,468 (+384) | 4,000 -> 4,000 | 800 -> 800 | `3.000 x 1.594 x 1.101` | 6 (`primary, secondary, accent, metal, trim, glass`) |
| `craft/personal-ship` | `personal-ship.b0b87e41.glb` -> `personal-ship.adee1c66.glb` | 70,452 -> 91,956 (+21,504) | 3,486 -> 4,780 (+1,294) | 3,044 -> 4,172 (+1,128) | 3,044 -> 4,000 (+956) | 800 -> 800 | `9.000 x 6.200 x 2.700` | 5 (`hull, trim, glass, thruster, underside`) |

### Geometry Improvements (`tools/models/generate/craft-surfaces.ts`, `flycycle.ts`, `personal-ship.ts`)

- **Flycycle:** added sculpted windscreen trim brow arch, central steering stem/yoke, twin front fork struts, symmetric rider knee bolsters, raised footboard outer heel-guard rails, forward cheek intake scoops, centerline dorsal tail stabilizer fin, and recessed rear tail-lamp bezel/lens. All new solids are closed 2-manifold, outward-wound, bilaterally symmetric, embedded into parent bodies (zero floating pieces), and strictly inside `3.0 x 1.6 x 1.12 m`.
- **Personal Ship:** added continuous forward windshield center spine rib, aft canopy-to-dorsal-spine fairing collar arch, sculpted wing-root chine fillets (preserving the three stepped wing fences at `|side| in [1.55, 2.35]`), articulated wingtip nav-pod fairings with forward glass beacon lenses, forward intake splitter cowlings, deeper recessed twin rear nacelle engine shrouds + inner thruster throats, recessed bow sensor beacon + glass lens, and landing-gear oleo shock-piston collars + skid footpad brackets (`y >= 0.045`, keeping exact `minY = 0`).
- Regenerated both `.glb`s, `SOURCE.md` files, and `assets/models/manifest.json` deterministically via `pnpm models import`; `pnpm models check` passed across all 153 models.

## Chase-Cam Roll & 1st-Person Cockpit Toggle (`V` Key)

- **Subtle Chase-Cam Banking Roll (`packages/render/src/frame/camera.ts`, `uniforms.ts`, `renderer-frame.ts`, `renderer-shared.ts`, `apps/web/src/models/chase-flight.ts`):**
  - Added optional `roll = 0` parameter to `viewProjection` (preserving exact identity when `roll === 0` and full invertibility / TAA `prevViewProj` accuracy) and `UniformInputs.rollRad`.
  - `executeRendererFrame` smoothly EMA-couples craft bank roll (~17% of full vehicle bank, clamped to `±0.2 rad`, zeroed under `reducedMotion`, dismount, or ring change) into the camera projection.
  - `stepChaseFlightPose` exposes `cameraRollRad` (`CHASE_CAMERA_ROLL_COUPLING = 0.18`, zeroed under `reducedMotion` or free-look).
- **1st-Person Cockpit Toggle (`apps/web/src/models/craft-camera-view.ts`, `chase-flight.ts`, `chase-driver.ts`, `apps/web/src/world-screens/cockpit/controller.ts`, `view.ts`):**
  - Added a shared, ref-counted capture-phase `V` keybind (`attachCraftCameraViewToggle`) active only while mounted in Flycycle or Personal Ship, guarded against editable inputs/textareas/contentEditable, modifiers, modals, and Clean View (leaving foot/suit `V` bindings untouched).
  - Pressing `V` while mounted switches between **Chase View** (exterior craft + steering reticle + jitter-free bottom HUD strip with subtle `V View` hint) and **1st-Person Cockpit View** (open Flycycle anchored at pilot eye `[0.38, -1.42]` behind the 3D console; enclosed Personal Ship exterior shell hidden to prevent opaque canopy occlusion; `cockpitController.setViewMode('first-person')` activates the diegetic 3D HTML-in-canvas cockpit console).
  - Dismounting, switching rings, or tearing down cleanly restores `'chase'` view; switching vehicles while mounted updates shell visibility and cockpit layout immediately.

## Verification & Hardware Status

- **Software checks (executed locally):**
  - `pnpm models check`: passed (153 models).
  - `tools/models` generator tests (`flycycle.test.ts`, `personal-ship.test.ts`): 16/16 passed (manifoldness, winding, unit normals, UVs, bounds, symmetry, determinism, `MODEL_LIMITS.craft`).
  - `packages/render` frame tests (`camera.test.ts`, `uniforms.test.ts`): 12/12 passed.
  - `apps/web` unit & Chromium tests (`chase-flight.test.ts`, `craft-models.test.ts`, `cockpit.test.ts`, `cockpit.browser.test.ts`): 19/19 passed.
  - Full `pnpm check`: recorded on the final commit comment on PR #7325.
- **Physical GPU visual check (`needs-gpu-check`):**
  - Interactive visual inspection of rear chase, near/mid/far LOD transitions, banking camera roll, and 1st-person cockpit view on Low and High presets on a physical WebGPU device remains tracked via the `needs-gpu-check` label on PR #7325 (no binary captures committed per `#5306`).
