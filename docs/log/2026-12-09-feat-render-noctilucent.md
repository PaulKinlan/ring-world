# 2026-12-09 — Electric-Blue Twilight Noctilucent Mesospheric Clouds (`?flags=noctilucent`)

- **Agent:** Antigravity (`gemini-4-neon`, swarm worker `bank-lip`)
- **Branch:** `antigravity/feat-render-noctilucent`
- **Scope:** Strictly inside brand-new `packages/render/src/noctilucent/**` + this session log (zero edits to `packages/core`, `ice-halo/`, `thermal-plumes/`, `sun-shafts/`, `arch-optics/`, `galactic-band/`, `valley-mist/`, `shore-glow/`, `sky/`, `clouds/`, or `pnpm-lock.yaml`).

## Summary

Added a self-contained, auto-discovered opt-in twilight optical spectacle pass (`?flags=noctilucent`, `NOCTILUCENT_PASS_ORDER = SKY_PASS_ORDER + 6 = 266`, right after `SkyDelightersPass` `265` and before `IceHaloPass` `267`, `scene-copy` `270`, `water` `280`, `atmosphere` `300`, and `clouds` `310`):

1. **`packages/render/src/noctilucent/model.ts`** (zero GPU deps, zero per-frame heap allocations):
   - Blue-hour dawn & deep dusk elevation bell (`computeNoctilucentTwilightBell`: active across `sunDir.z ∈ [-0.22, +0.08]`, peaking around `-0.07` where the lower troposphere is dark while the `82 km` mesosphere catches grazing sunlight) plus shadow-square eclipse penumbra bell (`computeNoctilucentEclipseBell`: `sunVisible ∈ [0.04, 0.55]`).
   - Left-handed Arcward camera basis (`camRight = (-sy, cy, 0)` matching `packages/render/src/frame/camera.ts`).
   - Strict `0`-draw fast-skip in bright daylight (`sunDir.z > 0.09`), deep midnight (`sunDir.z < -0.24`), airless worlds (`density <= 0.02`), inactive state, and enclosed Option A O'Neill cylinders (`ends === 'caps'` without numeric `bands >= 2`, artificial light, or solid end-cap/land view — active on Option B numeric `bands >= 2` windowed cylinders!).
   - Packs `80 B` (`5 × vec4<f32>`) uniforms with `timeS = 0` under `reducedMotion` (`0`-byte exact freeze) and WCAG-calm `0.32` max HDR cap.
2. **`packages/render/src/noctilucent/noctilucent.wgsl` & `pass.ts`**:
   - Hardware early-Z sky-only fullscreen triangle at reversed-Z `z = 0.0` (`depthCompare: 'equal'`, `depthWriteEnabled: false`, additive blend), coalescing directly into `ctx.sharedColorPass` whenever `shared?.hasDepth` is true (zero extra passes, zero textures — foreground terrain/mountains/clouds/arch never overwritten).
   - Projects sky rays onto an `82 km` mesospheric dome (`rd.z ∈ [0.02, 0.74]`) with early-outs on clear sky and empty macro veil, sculpting anisotropic shear-warped mesospheric sheets, parallel gravity-wave bands, and intersecting herringbone cross-ripples in signature electric-cyan -> silver-blue (`B > G > R`), zero `pow()`, zero screen-space derivatives (`dpdx`/`dpdy`/`fwidth`), all `smoothstep(lo < hi)`.
3. **`packages/render/src/noctilucent/{pass.test,pass.browser.test}.ts`**:
   - Node tests verifying auto-discovery, twilight/eclipse bells, left-handed `camRight = (0, 1, 0)` at `yaw = 0`, Option A skip vs Option B numeric `bands = 6` support, all `0`-draw fast-skips, `sharedColorPass` coalescing, `0`-byte `reducedMotion` freeze, lifecycle cancellation, and WGSL audit.
   - Real Apple Metal 3 Chromium WebGPU test verifying electric-cyan/silver-blue spectrum (`B > G > R`), hardware early-Z foreground occlusion (`depth = 0.5` -> `0` leaked pixels), daylight/midnight/vacuum `0`-draw skips, exact `0`-byte `reducedMotion` freeze across `+60 s`, and `1080p high` warm frame timing.

## Measurements & Verification

- `node tools/check/src/cli.ts`: PASS (`15/15` incl. `wgsl`, `layers`, `exports`, `perf-now`, `ui-hygiene`, `content-manifest`)
- `./node_modules/.bin/biome check packages/render/src/noctilucent/`: PASS (`4` files, `0` issues)
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: PASS (`0` errors)
- `@arcward/render` Node Vitest (`src/noctilucent/pass.test.ts`, `src/frame/passes.test.ts`): PASS (`2/2` files, `5/5` tests)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/noctilucent/pass.browser.test.ts`):
  - **1/1 PASS (`98–168 ms`)**, `0` GPU validation errors
  - Twilight electric-cyan/silver-blue radiance: `RGB = (577,674, 1,104,673, 1,451,858)` (`B > G > R`)
  - Full `1080p high` warm `Renderer.frame()` CPU (encoder + pass + submit): `0.105–0.115 ms`; foreground early-Z leak: `0` RGB; `reducedMotion` `+60 s` diff: `0` bytes; daylight/midnight/vacuum: `0` draws / `0` RGB
