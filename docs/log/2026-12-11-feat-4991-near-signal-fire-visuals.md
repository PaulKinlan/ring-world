# 2026-12-11: Near signal fire visuals — sculpted flame & deferred ground firelight (#4991)

Tool: `[antigravity auto]` (swarm role `light`), branch `antigravity/feat-4991-near-signal-fire-visuals`.

## Goal

Follow-up to `render-signal-fires` (#4925, PR #4965, design 52, design 33): bring near signal
fires (and shared shelter hearths via `ShelterHearthPass`) to the visual bar:

1. Replace the placeholder circular glow blob in `ShelterHearthPass` with a sculpted,
   multi-tongue procedural flame with lively flicker and blackbody colour temperature (Hero and
   Laptop settings), shared automatically by both `SignalFiresPass` and `ShelterHearthPass`.
2. Add real warm firelight illuminating nearby ground, rocks, and surroundings through the shared
   light model (`@arcward/light` `skyLight` & `sunVisible` + `frame.exposure.x`), within the
   `0.10 ms` hero GPU budget for 4 near + 2,000 far signal fires.
3. Verify on real Apple Metal 3 hardware at night (`t = 0.02`) and dusk (`t = 0.755`), with
   before/after screenshots of `packages/render/workbench/signal-fires.html?view=near`.

## What changed

- `packages/render/src/shelter-hearth/types.ts`: expanded `ShelterHearthUniforms` to 24 floats
  (96 bytes, adding `tuning = (qualityTier, firelightGain, firelightHdrCap, sunVisible)`), added
  firelight reach & budget constants (`SHELTER_HEARTH_FIRELIGHT_MIN_RADIUS_M = 13`,
  `MAX = 28`, `RADIUS_SCALE = 8.5`, `HDR_CAP = 0.72`, `GPU_BUDGET_MS = 0.08`), pure
  `shelterHearthFirelightRadiusM()`, and `firelightDrawCalls` stat.
- `packages/render/src/shelter-hearth/shelter-hearth.wgsl`: replaced the circular radial dome with
  a grounded coal/ember cradle + upward-advected domain-warped FBM (`shFlameFbm`: 3 octaves on
  Hero, 2 on Laptop), 3 swaying tapered flame tongues + detached crown wisps on Hero (2 on
  Laptop), 4-stop physical blackbody ramp (crimson -> vermilion -> amber -> white-gold core),
  crisp premultiplied silhouette opacity for day/dusk/night legibility, and restrained outer air
  scatter. Preserves power-free/derivative-free WGSL, ordered `smoothstep(lo < hi)`, dual
  `shader-f16`/`f32`, strict vacuum honesty, WCAG-calm flicker (`<= 1.15 Hz`), and exact 0-byte /
  0-px `reducedMotion` freeze.
- `packages/render/src/shelter-hearth/firelight.wgsl`: new deferred local firelight shader running
  inside the exact same `depthReadOnly: true` render pass (0 extra TBDR load/store passes).
  Projects each fire's 3D light sphere to a tight conservative screen-space quad, rejects empty
  sky pixels (`sceneDepth <= 1e-6`), unprojects reversed-Z `depthTex`, reconstructs edge-preserving
  surface normals, and adds physically-based flickering Lambertian + grazing rim firelight scaled
  by `@arcward/light` (`skyLight`, `sunVisible`) and `frame.exposure.x`.
- `packages/render/src/shelter-hearth/pass.ts`: compiles & caches the companion firelight pipeline
  and bind group with zero per-frame allocations, executes firelight + flame in the same
  `depthReadOnly: true` pass (both coalesced `sharedColorPass` and standalone), and exposes
  `setFirelightEnabled(enabled)`.
- `packages/render/src/signal-fires/pass.ts`: forwards `setFirelightEnabled` and
  `lastFirelightActive` to its private `ShelterHearthPass` instance.
- `packages/render/src/signal-fires/workbench.ts` & `packages/render/workbench/signal-fires.html`:
  enabled real terrain (`enableTerrain: true`) on preloaded L0 tile `ts = 0`, grounded near fires
  via `syntheticHeightRaw`, added a workbench-only basalt hearth-stone ring & surrounding boulder
  pass (`createSignalFireHearthRocksPass`), added Dusk (`0.755`) to the time selector, and added
  `?firelight=0` toggle for direct before/after comparison.
- Updated and expanded unit + browser tests in `shelter-hearth/pass.test.ts`,
  `shelter-hearth/pass.browser.test.ts`, `signal-fires/pass.test.ts`, and
  `signal-fires/pass.browser.test.ts`.

## Measurements & Verification

- Pending real Apple Metal 3 hardware run, GPU timestamp measurement, and visual inspection of
  night (`t = 0.02`) and dusk (`t = 0.755`) before/after workbench screenshots.
