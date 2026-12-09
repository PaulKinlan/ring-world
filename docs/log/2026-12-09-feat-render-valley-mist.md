# 2026-12-09 — Dawn/Dusk Low-Lying Valley & River-Basin Ground Mist (`?flags=valley-mist`)

- **Tool / Model:** Antigravity (`gemini-4-neon`, swarm role `@terrain-fix`)
- **Branch:** `antigravity/feat-render-valley-mist`
- **Scope:** Brand-new, 100% file-disjoint folder `packages/render/src/valley-mist/**` + session log (zero edits to `packages/core`, `index.ts`, `shore-glow/`, `waterfalls/`, `sky/`, `atmosphere-hifi/`, `weather/`, `terrain/`, `arch-optics/`, `sun-shafts/`, `thermal-plumes/`, `habitat-lights/`, or `pnpm-lock.yaml`).

## What was built

1. **Auto-Discovered Atmospheric Veil Pass (`packages/render/src/valley-mist/pass.ts`, `types.ts`, `model.ts`):**
   - Auto-discovered strictly behind `?flags=valley-mist` at `VALLEY_MIST_PASS_ORDER = PASS_ORDER.atmosphere + 2` (`302`), coalescing directly into `ctx.sharedColorPass` with premultiplied alpha blending, zero extra passes or textures, and zero per-frame heap allocations.
   - Strict `0`-draw fast-skip (`shouldSkipValleyMist`) on airless worlds (`density <= 0.02`), dry deserts (`oceanFraction <= 0.01`), bright high noon (`sunDir.z > 0.55`), and extreme orbit altitudes (`camH > 4,000 m`).
   - Smooth dawn/dusk/blue-hour strength curve (`computeValleyMistStrength`), `4,096 m`-wrapped world coordinates (`96 B` uniform layout), WCAG-calm `VALLEY_MIST_MAX_ALPHA = 0.68`, and `setReducedMotion(boolean)` freezing wind-drifted wisps to exact `0`-byte frames.

2. **Analytical Height-Exponential Valley Mist Shader (`packages/render/src/valley-mist/valley-mist.wgsl`):**
   - Zero fragment derivatives (`dpdx`/`dpdy`/`fwidth`), zero `pow()`, dynamic-res safe via `textureDimensions(depthTex)`.
   - Strict early-outs on sky pixels (`depth <= 1e-6`, exact `0`-pixel leak) and pure high-mountain rays (`camH > 1.8 * ceilingM && hitH > 1.25 * ceilingM`).
   - Closed-form height-exponential integral (`exp(-max(h, 0) / 42 m)`) pooling rich mist in coastal/river basins (`h < 140 m`) while keeping mountain ridges & alpine peaks crisp above the mist deck, modulated by slow 2-octave wind-drifted wisps (`vmFbm2`), golden-sun forward Henyey-Greenstein Mie scatter toward the sun, and cool lavender-blue ambient scatter away from the sun.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **PASS (14/14)**
- `pnpm exec biome check packages/render/src/valley-mist/`: **PASS (5 files, 0 issues)**
- `@arcward/render tsc --noEmit`: **PASS (0 errors)**
- `@arcward/render` Node Vitest `src/valley-mist/pass.test.ts`: **1/1 file, 4/4 tests PASS** (`CPU pack = 110 ns/frame` norm vs `1,500 ns` budget)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU `src/valley-mist/pass.browser.test.ts`: **1/1 file, 2/2 tests PASS (`697 ms`)** (`0` GPU validation errors):
  - High noon (`sunDirZ = 0.85`): strict `0`-draw fast-skip (`lastDrawn === false`)
  - Dawn valley basin (`elev = 10 m`): `valleyDelta = 8.69` vs high mountain peak (`elev = 260 m`) `peakDelta = 0.00` and open sky `skyDelta = 0.00`
  - `reducedMotion` freeze across `+60 s`: exact `0`-byte freeze (`maxPixelDiff === 0`), live wind advection `maxPixelDiff > 2`
  - `1080p high` warm encode CPU `p50 = 0.010 ms` (well inside `0.18 ms` Metal 3 budget).
