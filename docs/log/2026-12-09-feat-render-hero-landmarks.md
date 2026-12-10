# 2026-12-09 — Deterministic 3D Hero Landmarks & Dusk Waypoint Beacons (`?flags=hero-landmarks`)

- **Agent / Model:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-render-hero-landmarks`
- **Scope:** 100% file-disjoint opt-in render pass strictly inside `packages/render/src/hero-landmarks/**` + this log file (zero edits to `packages/core`, `models/`, `groundcover/`, `fauna/`, `water/`, `terrain/`, `trees/`, `clouds/`, `sky/`, `waterfalls/`, `arch-optics/`, or `pnpm-lock.yaml`).

## What Was Built

1. **Deterministic Wrap-Safe Placement & Zero-Allocation Packing (`packages/render/src/hero-landmarks/placement.ts`):**
   - Auto-discovered strictly behind `export const flag = 'hero-landmarks'` at `HERO_LANDMARKS_PASS_ORDER = PASS_ORDER.trees + 14` (`234`, after `models` `230` and before `groundcover` `240` / `sceneCopy` `270`, so landmarks coalesce into `sharedColorPass` and automatically receive water reflections + atmospheric aerial perspective haze).
   - Ring-seeded wrap-safe `768 m` cell grid around the full circumference `C` (`floorMod`, `deltaAlong`) placing sparse monumental landmarks on dry ridges and scenic coastal overlooks (`groundH > 1.8 m`, slope `<= 0.68`) within `4.5 km` (`MAX_VISIBLE = 64`).
   - Supports both open Ringworlds and closed O'Neill Cylinders (`ends === 'caps'`, capping landmark elevation safely below `0.42 * radiusM` and scaling proportions to `0.72x` inside cylinders).
   - Zero per-frame heap allocations (`createHeroLandmarkPackScratch`), bucketed into at most 3 instanced draws (one per archetype).

2. **Sculpted Procedural 3D Monument Atlas (`packages/render/src/hero-landmarks/meshes.ts`):**
   - Shared single vertex/index atlas (`< 128 KiB` total static + instance VRAM) with outward CW winding matching `FaunaPass` (`frontFace: 'cw', cullMode: 'back'`):
     - **Archetype 0 — Builder Obelisk Monolith** (`33.4 m` stepped octagonal plinth, hexagonal tapered basalt shaft, recessed metallic/luminous glyph band, alloy collar, floating zenith crystal).
     - **Archetype 1 — Ringworld Transit Portal Arch** (`28 m` span × `30 m` twin battered stone pylons, alloy caps, 14-segment sculpted overhead ring arch with luminous inner energy-conduit ring).
     - **Archetype 2 — Trailhead Waypoint Beacon Spire** (`36.8 m` buttressed hexagonal terrace plinth, central stone core, elevated alloy observation gallery deck, tapered beacon mast, soaring twilight lantern).
   - All foundation plinths embed `-2.0 m` below terrain height so monuments seat cleanly on sloped ridges with zero floating corners.

3. **PBR Stone/Alloy Shader, Zero Scale Shrinking & Restrained Dusk Beacons (`packages/render/src/hero-landmarks/landmarks.wgsl`, `pass.ts`):**
   - `shader-f16` packed varyings (`hlf16`/`hlvec2..4`) auto-enabled when supported by the adapter with transparent `f32` fallback.
   - **Zero scale shrinking:** vertex coordinates always use full true physical `scaleM`/`heightScale` across the entire `4.5 km` range; outer `3.5..4.5 km` dissolve uses interleaved gradient noise (IGN) screen-door dithering only when `distFade < 0.995`.
   - Carved weathered stone (procedural world-anchored height strata + grain + base plinth patina), brushed Builder alloy trim (metallic Schlick Fresnel + algebraic GGX specular + analytic horizon sky-bounce IBL, zero `pow()` calls), CSM shadows (`@group(1)`), and GTAO (`@group(2)`).
   - Restrained `sunVis`-gated twilight/night beacon luminescence (`0.22 Hz <= 0.35 Hz` calm shimmer, completely frozen to exact `0`-px delta when `setReducedMotion(true)`).
   - Coalesces directly into `ctx.sharedColorPass` when depth is writable (`prepassRan !== true`), respects reversed-Z `depthCompare: 'greater'` / `depthWriteEnabled: true`, and performs `0` draws when disabled or empty.

## Verification & Measurements

- **`node tools/check/src/cli.ts`:** PASS (`14/14` incl. `layers`, `imports`, `determinism`, `wgsl`, `perf-now`, `exports`, `content-manifest`).
- **`biome check packages/render/src/hero-landmarks/`:** PASS (`5` files, `0` issues).
- **`tsc -p packages/render/tsconfig.json --noEmit`:** PASS (`0` errors).
- **`@arcward/render` Node Vitest `src/hero-landmarks/pass.test.ts`:** **1/1 file, 5/5 tests PASS** (`CPU pack = 0.0934 ms`, real budget `< 0.25 ms`).
- **`@arcward/render` real Apple Metal 3 Chromium WebGPU `src/hero-landmarks/pass.browser.test.ts`:** **1/1 file, 3/3 tests PASS**, **`0` GPU validation errors**:
  - Compiles both `f32` and `shader-f16` (`f16=true`) with `0` errors.
  - **`gpu.hero-landmarks` (`1080p high`, `drawn=17`, `calls=3`, `n=16`):** **`p50 = 0.0297 ms`**, `p95 = 0.3555 ms` (**8.4× under `< 0.25 ms` Metal 3 budget**!).
  - Verified coalesced `sharedColorPass` rendering, reversed-Z foreground depth occlusion (`0` leaked pixels), dusk/night beacon luminescence (`maxChannel > bare + 80` at `sunVis = 0`), exact `0`-px `reducedMotion` freeze across `+2.27 s`, O'Neill Cylinder (`ends === 'caps'`) rendering, and `0`-draw dormant skip.
