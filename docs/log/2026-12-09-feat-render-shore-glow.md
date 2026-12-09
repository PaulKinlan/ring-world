# 2026-12-09 — Nocturnal Bioluminescent Shoreline Surf & Shallow-Lagoon Glow (`?flags=shore-glow`)

- **Tool / Model:** Antigravity (`gemini-4-neon`, swarm role `@terrain-fix`)
- **Branch:** `antigravity/feat-render-shore-glow`
- **Scope:** Brand-new, 100% file-disjoint folder `packages/render/src/shore-glow/**` + session log (zero edits to `packages/core`, `index.ts`, `water/`, `waterfalls/`, `sky/`, `atmosphere-hifi/`, `weather/`, `terrain/`, `arch-optics/`, `sun-shafts/`, or `pnpm-lock.yaml`).

## What was built

1. **Auto-Discovered Post-Water Pass (`packages/render/src/shore-glow/pass.ts`, `types.ts`):**
   - Auto-discovered strictly behind `?flags=shore-glow` at `SHORE_GLOW_PASS_ORDER = PASS_ORDER.water + 10` (`290`), strictly after `WaterPass` (`280`) and before `AtmospherePass` (`300`), coalescing directly into `ctx.sharedColorPass` with additive blending, zero extra render passes, zero extra textures, and zero per-frame heap allocations.
   - Strict `0`-draw fast-skip (`shouldSkipShoreGlow`) during bright daylight (`sunVis > 0.35`), on airless worlds (`atmosphere.density <= 0.01`), on dry worlds (`oceanFraction <= 0.01`), and at extreme altitudes (`camH > 2,500 m`).
   - Full `setReducedMotion(boolean)` / `reducedMotion` option support freezing wave drift and tide sparkle cleanly to an exact `0`-byte frame diff.

2. **Ring-Seeded Palette & Precision-Safe Uniform Model (`packages/render/src/shore-glow/model.ts`):**
   - Deterministic ring-seeded bioluminescent hue accent (`shoreGlowHueAccent`) spanning cyan-aqua through marine teal to emerald-turquoise (`G + B >> R`), strictly bounded by `SHORE_GLOW_MAX_LUMA = 0.42` (WCAG-calm, zero strobe).
   - `4,096 m`-wrapped camera `(s, u)` coordinates in `packShoreGlowUniforms` (`5 × vec4<f32> = 80 B`) keeping world-anchored shoreline surf & sparkle free of float32 jitter even on `1,000,000 km` Great Rings.

3. **Early-Out Depth-Reconstructed WGSL Shader (`packages/render/src/shore-glow/shore-glow.wgsl`):**
   - Zero fragment derivatives (`dpdx`/`dpdy`/`fwidth`), dynamic-res safe via `textureDimensions(depthTex)`.
   - Early exits immediately on sky pixels (`depth <= 1e-6`), far pixels (`dist2 >= 700^2`), and inland/highland/deep-basin pixels (`worldH` outside `[-0.5 m, +0.9 m]` after ring-curvature correction) BEFORE any noise ALU.
   - Renders organic drifting bioluminescent wave-break ribbons + fine near-field wet-sand tide sparkle along dusk/night/eclipse shorelines.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **PASS (14/14 incl. `wgsl`, `exports`, `content-manifest`)**
- `pnpm exec biome check packages/render/src/shore-glow/`: **PASS (5 files, 0 issues)**
- `@arcward/render tsc --noEmit`: **PASS (0 errors)**
- `@arcward/render` Node Vitest `src/shore-glow/pass.test.ts`: **1/1 file, 4/4 tests PASS** (`ShoreGlowPass CPU pack = 112 ns/frame` norm vs `1,500 ns` budget)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU `src/shore-glow/pass.browser.test.ts`: **1/1 file, 2/2 tests PASS** (`0` WebGPU validation errors):
  - Bright daylight (`t = 0.50`): strict `0`-draw fast-skip (`lastDrawn === false`)
  - Night coastal beach (`h = -2..+18 m`): `10,668` lit coastal pixels, `sumRGB = (241,782, 1,652,825, 1,677,937)` (`(G+B)/R = 13.8×` pure cyan-teal emission)
  - Inland highland (`h > 16 m`): exact `0`-pixel leak (`maxPixelDiff === 0`)
  - `reducedMotion` across `+40 s` delta: exact `0`-byte freeze (`maxPixelDiff === 0`), live motion `maxPixelDiff > 4`
  - `1080p high` warm encode CPU `p50 = 0.010 ms` (full `terrain + shore-glow` frame well inside Metal 3 budget).
