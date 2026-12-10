# 2026-12-10 — M3/M5 Underground Caves Glow Polish: Diamond Crystal Facets, shader-f16, WCAG reducedMotion & Standalone HiFi-TAA Viewport

- **Tool / Model:** Antigravity (`gemini-4-neon`, `@bank-lip`)
- **Branch:** `antigravity/feat-render-underground-caves-polish`
- **Scope:** `packages/render/src/underground-caves/{underground-caves.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` + this log.

## Improvements
1. **Diamond-Faceted Crystal Sheen & Hue-Safe HDR Cap (`underground-caves.wgsl`):**
   - Added diamond-faceted cross-sheen (`diamond`/`facet`) on mineral crystal veins (`isCrystal`) with hue-safe HDR clamping (`<= 2.4`).
2. **Hardware `shader-f16`, WCAG `reducedMotion`, & Standalone HiFi-TAA Viewport (`pass.ts`):**
   - Added automatic `shader-f16` fragment color-ALU mode (`buildUndergroundCavesShaderWgsl(useF16)`, `usingF16`) with `f32` fallback while keeping world/torus/depth math strictly `f32`.
   - Added `reducedMotion` option + `setReducedMotion(boolean)` freezing spore drift and crystal/ember pulsing `0`-byte/`0`-px across time.
   - Paired standalone `beginRenderPass` with `applySharedColorViewport(rp, w, h)` (`pr-quality-guards` clean, fixing scaled HiFi-TAA internal targets).

## Verification (Real Apple Metal 3 Hardware GPU)
- `biome check packages/render/src/underground-caves/`: **PASS (7 files, 0 issues)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (0 errors)**
- `node tools/check/src/cli.ts`: **PASS (17/17 incl. `pr-quality-guards`)**
- `@arcward/render` Node Vitest (`src/underground-caves/`, `src/frame/passes.test.ts`): **PASS (4/4 files)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`src/underground-caves/pass.browser.test.ts`): **PASS (1/1 file, 3/3 tests, `365 ms`, `0` GPU validation errors; `warm frame CPU best = 0.155 ms`, exact `0`-px `reducedMotion` freeze across `+45 s`, `f16=true`)**
