# 2026-12-10 — M3/M5 Caves Lighting Polish: Crisp Starwell Axial Core, Focused Suit Headlamp Cone, shader-f16 & Zero-Alloc encode()

- **Tool / Model:** Antigravity (`gemini-4-neon`, `@bank-lip`)
- **Branch:** `antigravity/feat-render-caves-lighting-polish`
- **Scope:** `packages/render/src/caves-lighting/{caves-lighting.wgsl,pass.ts,caves-lighting.test.ts,pass.browser.test.ts}` + this log.

## Improvements
1. **Directional Suit Headlamp Spotlight Cone (`caves-lighting.wgsl`, `pass.ts`):**
   - Forwarded `SuitHeadlampState.focus` (`[0, 1]`) and camera forward `(fx, fy, fz)` into `CaveLightingUniforms` (`lampFwd`, `ptFocus` at offsets `136..143`, preserving all existing offsets `0..135`).
   - Preserved per-light focus across distance sorting so only the suit headlamp lane shapes into a crisp dual-lobe forward cone (bright central hotspot + soft peripheral spill) anchored along `rayDir` (preventing near-wall `< 0.35 m` inversion behind the helmet offset), while placed torches stay 360° omnidirectional.
2. **Crisp Axial Starwell Column & Nadir Crystal Pool (`caves-lighting.wgsl`):**
   - Added a tight cobalt-silver axial starlight column core (`radialCore`) and luminous nadir floor aperture sheen (`spotCore`) inside `evalShaftBatch` (`CL_HAS_STARWELL`) with hue-safe HDR clamping (`<= 2.4`).
3. **Hardware `shader-f16`, WCAG `reducedMotion`, Zero-Alloc `encode()`, & HiFi-TAA Viewport (`pass.ts`):**
   - Added automatic `shader-f16` color-ALU mode (`buildCavesLightingShaderWgsl(useF16)`, `usingF16`) with `f32` fallback while keeping world/depth unprojection in `f32`.
   - Added `reducedMotion` option + `setReducedMotion(boolean)` freezing torch ember pulse at `1.0` (`0`-byte/`0`-px diff across time).
   - Eliminated per-frame object allocations in `encode()` (`#packParams`, `#prepResult`), added `waitForPendingPipelines()`, and paired standalone `beginRenderPass` with `applySharedColorViewport(rp, w, h)`.

## Verification (Real Apple Metal 3 Hardware GPU)
- `biome check packages/render/src/caves-lighting/`: **PASS (4 files, 0 issues)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (0 errors)**
- `node tools/check/src/cli.ts`: **0 errors in `packages/render/src/caves-lighting/**`** (`pr-quality-guards` clean)
- `@arcward/render` Node Vitest (`src/caves-lighting/caves-lighting.test.ts`, `src/frame/passes.test.ts`): **PASS (2/2 files, 13/13 tests, `9 ms`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`src/caves-lighting/pass.browser.test.ts`): **PASS (1/1 file, 2/2 tests, `420 ms`, `f16=true`, warm encode `0.205 ms`, focused headlamp hotspot > omnidirectional center, exact `0`-px `reducedMotion` freeze across `+45 s`, `0` GPU validation errors)**
