# 2026-12-09 — Aviation Anti-Solar Cloud Glory & Concentric Diffraction Corona (`?flags=cloud-glory`)

- **Agent:** Antigravity (`gemini-4-neon`, swarm worker `bank-lip`)
- **Branch:** `antigravity/feat-render-cloud-glory`
- **Scope:** Strictly inside brand-new `packages/render/src/cloud-glory/**` + this session log (zero edits to `packages/core`, `noctilucent/`, `ice-halo/`, `thermal-plumes/`, `sun-shafts/`, `arch-optics/`, `galactic-band/`, `valley-mist/`, `shore-glow/`, `sky/`, `clouds/`, or `pnpm-lock.yaml`).

## Summary

Added a self-contained, auto-discovered opt-in aviation optical spectacle pass (`?flags=cloud-glory`, `CLOUD_GLORY_PASS_ORDER = PASS_ORDER.clouds + 34 = 344`, right after `sun-shafts` `343` and before `avatars` `349` / `resolve` `350`):

1. **`packages/render/src/cloud-glory/model.ts`** (zero GPU deps, zero per-frame heap allocations):
   - Altitude (`> 120 m` AGL smooth onset to `420 m`), atmospheric density, moisture/haze, solar visibility, and solar elevation strength curve (`computeCloudGloryStrength`).
   - Left-handed Arcward camera basis (`camRight = (-sy, cy, 0)` matching `packages/render/src/frame/camera.ts`).
   - Strict `0`-draw fast-skips for `low-altitude` (`camH <= 120 m`), `vacuum` (`density <= 0.02`), `night` (`sunVis <= 0.15`), `below-horizon` (`sunDir.z <= 0.05`), `behind-camera` (`dot(camFwd, -sunDir) <= 0.25`), `off-screen` (exact perspective NDC projection of `-sunDir` with `12.5°` glory margin), and `inactive`.
   - Packs `80 B` (`5 × vec4<f32>`) uniforms with `timeS = 0` under `reducedMotion` (`0`-byte exact freeze) and WCAG-calm `0.30` max HDR cap.
2. **`packages/render/src/cloud-glory/cloud-glory.wgsl` & `pass.ts`**:
   - Strictly reversed-Z depth-gated (`textureLoad(depthTex, px, 0)`, rejecting open empty sky `sceneDepth <= 1e-6` with exact `0` RGB), coalescing cleanly into both depthless and `hasReadOnlyDepth` `ctx.sharedColorPass` via `createSharedColorPipelines` / `resolveSharedColorPipeline` (never sampling writable depth, zero extra render passes or textures).
   - Fast cosine cone early-out (`cosAnti < 0.9755`, skipping >95% of pixels outside `12.6°`), exact small-angle algebraic arc angle `thetaDeg = sqrt(2 * (1 - cosAnti)) * 57.2958` (zero `pow()`, zero `acos()`, zero screen-space derivatives), concentric `0°` pearl-gold aureole, 1st-order Mie diffraction glory (`~2.5°..5.5°`, inner-blue -> green -> outer-red), softer 2nd-order diffraction ring (`~7.0°..10.2°`), and gentle drifting mist shimmer (`0`-byte `reducedMotion` freeze).
3. **`packages/render/src/cloud-glory/{pass.test,pass.browser.test}.ts`**:
   - Node tests covering auto-discovery, all fast-skips (`vacuum`, `low-altitude`, `night`, `below-horizon`, `behind-camera`, `off-screen`, `inactive`), left-handed `camRight = (0, 1, 0)` at `yaw = 0`, `readOnlyDepth`/`depthless` coalescing, `0`-byte `reducedMotion` freeze, lifecycle cancellation, and WGSL audit.
   - Real Apple Metal 3 Chromium WebGPU test verifying open empty sky (`0` RGB), lower surface (`depth = 0.25`) concentric aureole + 1st-order `B > R` inner / `R > B` outer dispersion + 2nd-order ring + `0` far-corner leak, off-center `+u` anti-solar horizontal alignment (`rightHalf > leftHalf`), exact `0`-byte `reducedMotion` freeze across `+60 s`, low-altitude/night/vacuum `0`-draw skips, and `1080p high` warm frame CPU timing.

## Measurements & Verification

- `node tools/check/src/cli.ts`: PASS (`15/15` incl. `wgsl`, `layers`, `exports`, `perf-now`, `ui-hygiene`, `content-manifest`)
- `./node_modules/.bin/biome check packages/render/src/cloud-glory/`: PASS (`4` files, `0` issues)
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: PASS (`0` errors)
- `@arcward/render` Node Vitest (`src/cloud-glory/pass.test.ts`, `src/frame/passes.test.ts`): PASS (`2/2` files, `5/5` tests)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/cloud-glory/pass.browser.test.ts`):
  - **1/1 PASS (`259 ms`)**, `0` GPU validation errors
  - **`1080p high` warm frame CPU:** **`0.080 ms`** (`<= 0.08 ms` target)
  - Open sky (`depth = 0.0`): **`0` RGB**; `reducedMotion` `+60 s` diff: **`0` bytes**; `low-altitude`/`night`/`vacuum`: **`0` draws / `0` RGB**
