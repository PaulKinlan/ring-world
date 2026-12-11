# 2026-12-11: Near signal fire visuals — sculpted flame & deferred ground firelight (#4991)

Tool: `[antigravity auto]` (swarm role `light`), branch `antigravity/feat-4991-near-signal-fire-visuals`.

## Goal

Follow-up to `render-signal-fires` (#4925, PR #4965, design 52, design 33): bring near signal
fires (and shared shelter hearths via `ShelterHearthPass`) to the visual bar:

1. Replace the placeholder circular glow blob in `ShelterHearthPass` with a sculpted,
   multi-tongue procedural flame with lively flicker and blackbody colour temperature (Hero and
   Laptop settings), shared automatically by both `SignalFiresPass` and `ShelterHearthPass`.
2. Add real warm firelight illuminating nearby ground, rocks, and surroundings through the shared
   light model (`@arcward/light` `skyLight` & `sunVisible` + `frame.exposure.x`), within a
   measured GPU budget.
3. Verify on real Apple Metal 3 hardware at night (`t = 0.02`) and dusk (`t = 0.755`), with
   before/after screenshots of `packages/render/workbench/signal-fires.html?view=near`.

## What changed

- `packages/render/src/shelter-hearth/types.ts`: expanded `ShelterHearthUniforms` to 24 floats
  (96 bytes, adding `tuning = (qualityTier, firelightGain, firelightHdrCap, sunVisible)`), added
  firelight reach & budget constants (`SHELTER_HEARTH_FIRELIGHT_MIN_RADIUS_M = 13`,
  `MAX = 28`, `RADIUS_SCALE = 8.5`, `HDR_CAP = 0.56`, `GPU_BUDGET_MS = 0.08`), pure
  `shelterHearthFirelightRadiusM()`, and `firelightDrawCalls` stat.
- `packages/render/src/shelter-hearth/shelter-hearth.wgsl`: replaced the circular radial dome with
  a grounded coal/ember cradle + upward-advected domain-warped FBM (`shFlameFbm`: 3 octaves on
  Hero, 2 on Laptop), 3 swaying tapered flame tongues + detached crown wisps on Hero (2 on
  Laptop), 4-stop physical blackbody ramp (deep crimson tips -> fiery vermilion -> rich
  orange-amber -> incandescent white-gold heart) with internal convection eddies, crisp
  premultiplied silhouette opacity for night/dusk/day legibility, aspect-corrected crisp rising
  ember sparks, and restrained outer air scatter. Preserves power-free/derivative-free WGSL,
  ordered `smoothstep(lo < hi)`, dual `shader-f16`/`f32`, strict vacuum honesty, WCAG-calm flicker
  (`<= 1.15 Hz`), and exact 0-byte / 0-px `reducedMotion` freeze.
- `packages/render/src/shelter-hearth/firelight.wgsl`: new deferred local firelight shader running
  inside the exact same `depthReadOnly: true` render pass (0 extra TBDR load/store passes).
  Projects each fire's 3D light sphere (vertically trimmed around the ground plane) to a tight
  conservative screen-space quad, rejects empty sky pixels (`sceneDepth <= 1e-6`), unprojects
  reversed-Z `depthTex`, reconstructs edge-preserving surface normals (`1e-22 * scaleW^2` threshold
  eliminating near-camera small-pixel-area fallback seams), and adds physically-based flickering
  Lambertian + grazing rock-rim firelight scaled by `@arcward/light` (`skyLight`, `sunVisible`)
  and `frame.exposure.x`.
- `packages/render/src/shelter-hearth/pass.ts`: compiles & caches the companion firelight pipeline
  and bind group with zero per-frame allocations, executes firelight + flame in the same
  `depthReadOnly: true` pass (both coalesced `sharedColorPass` and standalone), and exposes
  `setFirelightEnabled(enabled)`.
- `packages/render/src/signal-fires/pass.ts`: forwards `setFirelightEnabled` and
  `lastFirelightActive` to its private `ShelterHearthPass` instance.
- `packages/render/src/signal-fires/workbench.ts` & `packages/render/workbench/signal-fires.html`:
  enabled real synthetic terrain (`enableTerrain: true`) on preloaded L0 tile `ts = 0`, grounded
  near fires via `syntheticHeightRaw`, added a workbench-only basalt hearth-stone ring &
  surrounding boulder pass (`createSignalFireHearthRocksPass`), added Dusk (`0.755`) to the time
  selector, and added `?firelight=0` toggle for direct before/after comparison.
- Updated and expanded unit + browser tests in `shelter-hearth/pass.test.ts`,
  `shelter-hearth/pass.browser.test.ts`, `signal-fires/pass.test.ts`, and
  `signal-fires/pass.browser.test.ts`.

## Visual Check (Real Apple Metal 3 Hardware)

Before reference: `docs/log/2026-12-11-render-signal-fires/near-night.jpg` (soft yellow circular
blob over pitch-black ground, stretched oval sparks, zero ground illumination).

After captures (`1280×720`, `apple · metal-3`, `0` console/GPU errors) in
`docs/log/2026-12-11-feat-4991-near-signal-fire-visuals/`:

- `near-night-after-high.jpg` (`?view=near&t=0.02&quality=high&hud=0`): sculpted multi-tongue
  roaring flame with hot white-gold heart, orange-amber body, crimson licking tips, crisp sparks,
  rising underlit smoke, and silky-smooth velvet-orange firelight wrapping across terrain slopes,
  hearth stones, and surrounding boulders (fire-facing stone facets illuminated warmly; far faces
  in dark shadow).
- `near-night-no-firelight.jpg` (`?view=near&t=0.02&quality=high&hud=0&firelight=0`): direct A/B
  showing the sculpted flame without ground illumination.
- `near-night-after-low.jpg` (`?view=near&t=0.02&quality=low&hud=0`): Laptop tier matches Hero
  art direction with 2-octave flame FBM and smooth ground/rock firelight.
- `near-dusk-after-high.jpg` (`?view=near&t=0.755&quality=high&hud=0`): warm firelight and bright
  flame silhouette contrasting cleanly against rose-lavender twilight horizon and indigo sky.
- `near-day-after-high.jpg` (`?view=near&t=0.50&quality=high&hud=0`): flame silhouette reads
  vividly in full daylight with restrained physical close-range warm ground bounce.
- `arch-night-after.jpg` (`?view=arch&t=0.02&quality=high&hud=0`): far clustered signal fires on
  the arch remain warm crisp points with zero regression.

Visual catch fixed during real-GPU inspection: an initial `1e-8 * scaleW^2` threshold in
`reconstructFirelightNormal` caused pixels closer than ~4.3 m (where world pixel area squared drops
below `1e-8`) to fall back to view-vector normals, producing a foreground ground seam. Lowering the
degenerate-cross-product guard to `1e-22 * scaleW^2` removed the seam completely at all distances.

## Real Apple Metal 3 GPU Measurements (`apple · metal-3`, `sw=false`, `0` errors)

### Coalesced Workbench (`workbench/signal-fires.html?view=near&t=0.02`, inside `sharedColorPass`)

| Mode | Viewport | Near / Far Fires | `frame p50` | Marginal Cost |
| --- | --- | --- | --- | --- |
| Pass disabled | `2560×1440` Hero | `0 / 0` | `0.49 ms` | baseline |
| Flame only (`firelight=0`) | `2560×1440` Hero | `4 / 1,943` | `0.61 ms` | `+0.12 ms` |
| Full (`firelight=1`) | `2560×1440` Hero | `4 / 1,943` | `0.60 ms` | **`+0.11 ms`** (`~0.00 ms` firelight delta) |
| Pass disabled | `1440×810` Laptop | `0 / 0` | `0.50 ms` | baseline |
| Full (`firelight=1`) | `1440×810` Laptop | `4 / 1,823` | `0.61 ms` | **`+0.11 ms`** |

### Standalone Uncoalesced Browser Test Timestamps (`vitest --project chromium-isolated`)

- `src/shelter-hearth/pass.browser.test.ts` (`1920×1080` high, `f16=true`, `12` massive `radiusM=5.5`
  hearths, `calls=2` in 1 pass): `p50 = 0.2964–0.8103 ms` (`0` GPU validation errors; comparable to
  prior `0.3596 ms` blob-only pass while adding sculpted 3-octave FBM flames + deferred firelight).
- `src/signal-fires/pass.browser.test.ts` (`4` near + `2,000` far, uncoalesced 2 standalone TBDR
  load/store passes + `opaqueGroundSlab`): `1440p high` `p50 = 0.8314 ms` (`p95 = 0.8821 ms`),
  `810p low` `p50 = 0.3080 ms` (`p95 = 0.3275 ms`), CPU+submit `0.060 ms`, `5/5` tests PASS.

## Verification

- Targeted Node tests (`shelter-hearth/pass.test.ts`, `signal-fires/pass.test.ts`,
  `signal-fires/far.test.ts`): `3/3` files / `29/29` tests PASS.
- Targeted Real Metal 3 WebGPU browser tests (`shelter-hearth/pass.browser.test.ts`,
  `signal-fires/pass.browser.test.ts`): `2/2` files / `7/7` tests PASS (`0` GPU validation errors).
- Off-GPU workspace check (`pnpm check --browser=none`) and final uncached `[chromium-slot]`
  `pnpm check` recorded below / on PR #5034.
