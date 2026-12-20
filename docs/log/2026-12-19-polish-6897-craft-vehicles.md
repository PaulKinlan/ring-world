# 2026-12-19 — Vehicle Polish: Flycycle & Personal Ship 3D Craft + Cockpit/Chase View (#6897)

- **Branch:** `antigravity/polish-6897-craft-vehicles`
- **Issue:** #6897
- **PR:** #7325

## Axis Convention Audit (`+z` vs `+x` vs `CRAFT_MODEL_PLACEMENT`)

Checked both craft generators against `CRAFT_MODEL_PLACEMENT` in `apps/web/src/models/packer.ts` and `modelToLocal` / `modelApplyAttitude` in `packages/render/src/models/`:

- **`craft/flycycle` (`tools/models/generate/flycycle.ts`):** Nose along `+z`, `+x` rider left, `+y` up, origin at base centre (`y = 0`). `CRAFT_MODEL_PLACEMENT.flycycle` uses `{ forwardM: 5.5, upM: -1.6, yawOffsetRad: 0 }`, which directly aligns `+z` with `+s` forward. Preserved unchanged.
- **`craft/personal-ship` (`tools/models/generate/personal-ship.ts`):** Nose along `+x`, `-z` starboard, `+y` up, origin at base centre (`y = 0`). `CRAFT_MODEL_PLACEMENT.ship` uses `{ forwardM: 11.0, upM: -2.8, yawOffsetRad: -Math.PI / 2 }`, rotating `+x` to `+s` forward and `-z` to `+u` starboard. Preserved unchanged along with existing save/manifest IDs, material slots, and bounds.

## 3D Craft Geometry & Asset Measurements

All new geometry lives in `tools/models/generate/craft-surfaces.ts` (closed 2-manifold solids, exact bilateral symmetry, positive outward signed volume, zero floating pieces, existing material slots and dimensions preserved):

- **Flycycle (`craft/flycycle`, Lancer):** Added sculpted windscreen trim brow arch, handlebar steering stem + twin angled front fork struts, symmetric rider knee bolsters and raised footbed heel-guard rails, forward cheek intake shrouds, centerline dorsal tail stabilizer fin, and recessed rear tail-lamp bezel + lens.
- **Personal Ship (`craft/personal-ship`, Swept Delta Cruiser):** Added continuous forward windshield center spine rib + aft canopy-to-dorsal-spine fairing collar, sculpted wing-root chine fillets (clear of the three stepped wing fences at `|z| in [1.55, 2.35]`), articulated wingtip nav-pod fairings with forward glass beacon lenses, forward shoulder intake splitter cowlings, sculpted twin rear nacelle outer shrouds + recessed thruster throats flanking the central chord bell, bow sensor/beacon housing + lens, and landing-gear oleo piston collars + reinforced skid footpad brackets.

| Craft | GLB file (before → after) | GLB bytes | Vertices | LOD0 tris (cap 15,000) | LOD1 tris (cap 4,000) | LOD2 tris (cap 800) | Bounds (m) | Materials |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| `craft/flycycle` | `flycycle.f8081e4c.glb` → `flycycle.c07335a5.glb` | 132,696 → 138,308 (+5,612) | 8,683 → 9,053 | 14,084 → 14,468 | 4,000 → 4,000 | 800 → 800 | `3.000 x 1.594 x 1.101` | 6 / 8 |
| `craft/personal-ship` | `personal-ship.b0b87e41.glb` → `personal-ship.adee1c66.glb` | 70,452 → 91,956 (+21,504) | 3,486 → 4,780 | 3,044 → 4,172 | 3,044 → 4,000 | 800 → 800 | `9.000 x 6.200 x 2.700` | 5 / 8 |

Regenerated deterministically with:

```sh
pnpm models import tools/models/generate/flycycle.ts --id craft/flycycle --kind craft --licence 'Arcward procedural' --export buildFlycycleModel
pnpm models import tools/models/generate/personal-ship.ts --id craft/personal-ship --kind craft --licence 'Arcward procedural' --materials hull,trim,glass,thruster,underside
pnpm models check
```

## Subtle Chase-Cam Banking Roll & 1st-Person Cockpit Toggle (`V`)

- **Banking-coupled camera roll:**
  - `packages/render/src/frame/camera.ts` (`viewProjection(..., roll = 0)`), `uniforms.ts` (`UniformInputs.rollRad`), `renderer-shared.ts` (`cameraRollRad`), and `renderer-frame.ts` apply smooth 60–120 Hz horizon roll (~17% of full vehicle bank, clamped `<= 0.20 rad`, zeroed under `reducedMotion`, dismount, or ring change) while keeping `prevViewProj` TAA reprojection exact and zero-allocation.
  - `apps/web/src/models/chase-flight.ts` exposes `CHASE_CAMERA_ROLL_COUPLING = 0.18` and `cameraRollRad` on `ChaseFlightFrame` (`0` under `reducedMotion` or free-look).
- **1st-person cockpit toggle (`V` key):**
  - `apps/web/src/models/craft-camera-view.ts` provides a shared, ref-counted capture-phase `V` hotkey binder inside the `world-features` chunk (zero `lazy-shared` pull, zero double-toggle across coexisting model/cockpit bridges). Guards against editable controls, modals, modifiers, and Clean View, and leaves `V` untouched when on foot or in suit.
  - `apps/web/src/models/chase-driver.ts` + `chase-flight.ts`: in `'first-person'` mode, Personal Ship hides its opaque enclosed exterior shell (`hideExteriorMesh: true`, clears `ModelPass` attitude) and hides the chase reticle; Flycycle positions its open nose fairing, sculpted brow arch, and handlebars at pilot eye (`forwardM: 0.38, upM: -1.42`) cleanly behind the 3D cockpit console (`forwardM: 0.72, downM: 0.22`) with damped attitude and zero clipping. Switching vehicles updates shell/placement cleanly; dismounting or changing rings restores `'chase'`.
  - `apps/web/src/world-screens/cockpit/controller.ts` & `view.ts`: syncs `setViewMode('first-person' | 'chase')` with `craft-camera-view` so pressing `V` transitions between the bottom screen-space HUD strip (now carrying a subtle `V View` hint badge hidden on `< 820px` mobile) and the diegetic 3D HTML-in-canvas cockpit console.

## Verification & Measurements

- `pnpm models check`: passed (153 models).
- `pnpm --filter @arcward/tool-models exec vitest run generate/flycycle.test.ts generate/personal-ship.test.ts`: 16/16 passed (closed 2-manifold, winding, normals, symmetry, bounds, `MODEL_LIMITS.craft`, determinism).
- `pnpm --filter @arcward/render exec vitest run src/frame/camera.test.ts src/frame/uniforms.test.ts`: 12/12 passed.
- `pnpm --filter @arcward/web exec vitest run src/models/chase-flight.test.ts src/craft/craft-models.test.ts src/world-screens/cockpit/cockpit.test.ts`: 16/16 passed (`cockpit` update `0.0053 ms`, budget `0.3 ms`).
- `pnpm --filter @arcward/web exec vitest run src/world-screens/cockpit/cockpit.browser.test.ts`: 3/3 Chromium tests passed.
- `pnpm --filter @arcward/web exec vitest run dev/worklet-dist.test.ts`: passed (`build=2657ms`, `preloads=8`, `bootClosure=57`, `bootFeaturesGz=46883`, zero `lazy-shared` leak).
- **Hardware / GPU verification (`needs-gpu-check`):** Automated tests ran on headless Chromium/Node software paths. Physical GPU visual inspection of near/mid/far chase, banking roll, and 1st-person cockpit framing on Low and High presets (`/?flags=craft,models,world-screens`, equip Flycycle and Personal Ship, bank left/right, press `V` to toggle cockpit view, dismount) remains to be verified on real GPU hardware (tracked with `needs-gpu-check`). No binary screenshots or videos committed (`#5306`).
