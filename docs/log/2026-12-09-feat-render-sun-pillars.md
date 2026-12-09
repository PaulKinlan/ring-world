# 2026-12-09 — Ice-Crystal Vertical Sun Pillars, Circumzenithal Arc & Aviation Subsun Glint (`?flags=sun-pillars`)

- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-sun-pillars`
- **Flag:** `?flags=sun-pillars` (default OFF; zero impact on default frames)
- **Owned files:** `packages/render/src/sun-pillars/**` + this log file (100% file-disjoint; zero edits to `packages/core`, `sky/`, `ice-halo/`, `cloud-glory/`, `twilight-arch/`, `axial-beams/`, `sky-rainbow/`, `sun-shafts/`, or `pnpm-lock.yaml`).

## What was built

Added a self-contained, auto-discovered fullscreen plate-crystal optics pass (`SunPillarsPass`, `order = 347 = PASS_ORDER.clouds + 37`, strictly after `CraftSlipstreamPass` 346 and before `SkyTrailsPass`/`ChordArcPass` 348):

1. **Strict `0`-Draw Fast-Skip Gates & Left-Handed Arcward Camera Basis (`model.ts`):**
   - Returns `active: false` (`0` GPU draws) on airless worlds (`density <= 0.02` -> `'vacuum'`), `wrecked`, enclosed Option A O'Neill cylinders (`ends === 'caps'` with `bands <= 1` -> `'cylinder-enclosed'`), deep night (`sunElev < -0.06 rad` -> `'night'`), and high noon (`sunElev > 0.56 rad` -> `'high-noon'`).
   - Packs exact left-handed Arcward camera basis matching `packages/render/src/frame/camera.ts` verbatim (`camRight = (-sin(yaw), cos(yaw), 0)` -> `(0, 1, 0)` at `yaw = 0`), solar azimuth & elevation, physical CZA zenith elevation (`1.00..1.32 rad`), dawn/dusk warmth, and `112 B` zero-allocation uniforms.
2. **Three Plate-Crystal Optical Phenomena with `shader-f16` + `f32` Fallback (`sun-pillars.wgsl`, `pass.ts`):**
   - Automatic `shader-f16` (`enable f16;`) + seamless `f32` fallback, coalescing into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via `createSharedColorPipelines`/`resolveSharedColorPipeline` (never sampling writable depth), dynres-safe `internalWidth`/`internalHeight`.
   - **Vertical Sun Pillar (`-0.06..0.35 rad`):** warm amber-gold (`R > G > B`) plate-crystal reflection column spanning `±20°` around the solar azimuth, strictly open-sky depth-gated (`sceneDepth <= 1e-6`) so terrain silhouettes keep exact `0` bleed.
   - **Circumzenithal Arc ("Sky Smile", `0.05..0.54 rad`):** strictly open-sky inverted spectral arc high above the sun with vivid red-bottom -> green-center -> blue-violet-top dispersion.
   - **Aviation Subsun Glint (`AGL > 180 m`, `0.04..0.54 rad`):** vertically elongated silvery-gold diamond reflection below the horizon at `-sunElev` over distant alpine/cloud decks (skipping near foreground depth `sceneDepth > 0.02`).
   - Zero `pow()`, zero fragment derivatives, all `smoothstep(lo < hi)`, WCAG-calm `0.28` HDR additive cap, and exact `0`-byte `reducedMotion` freeze.

## Verification & Measurements

- **Biome check:** `pnpm exec biome check packages/render/src/sun-pillars/` — 5 files checked, 0 issues.
- **Typecheck:** `pnpm --filter @arcward/render exec tsc --noEmit` — 0 errors.
- **Repo static checks:** `node tools/check/src/cli.ts` — 15/15 PASS.
- **Node unit tests:** `pnpm --filter @arcward/render exec vitest run --project node src/sun-pillars/pass.test.ts src/frame/passes.test.ts` — **2/2 files, 7/7 PASS** (`packSunPillarsInto = 1,058.3 ns/frame` vs `< 0.05 ms` budget).
- **Real Apple Metal 3 Chromium WebGPU tests:** `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sun-pillars/pass.browser.test.ts` — **1/1 file, 2/2 PASS (`170 ms`)**:
  - Vertical Sun Pillar renders warm amber-gold (`R > G > B`, `total > 200`).
  - Circumzenithal Arc renders inverted spectral dispersion (top half `B > R`, bottom half `R > B`).
  - Elevated Aviation Subsun renders cleanly at `AGL = 600 m` (`total > 150`).
  - `reducedMotion = true` freezes frames across `+60 s` to exact `0`-byte diff.
  - High noon, deep night, and vacuum fast-skip with strict `0` draws and `0` pixels.
  - Opaque terrain silhouette depth (`depth = 0.25`) yields exact `0`-px bleed.
  - `1080p high` warm encode CPU `p50 = 0.0050 ms` (`f16=true`, `sw=false` — 10× under `< 0.05 ms` real Metal 3 budget), `0` GPU validation errors.
