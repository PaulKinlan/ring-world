# 2026-12-10 — Fix `#3346` Part 2: Subterranean Backface-Culled Sky & Terrain Veil (`?flags=caves-lighting`)

- **Tool / Model:** Antigravity (`gemini-4-neon`)
- **Branch:** `antigravity/fix-3346-caves-lighting-subterranean-sky`
- **Scope:** Strictly inside `packages/render/src/caves-lighting/**` + this log file (disjoint from `@visual-qa`'s Part 1 left-rail layout fix in `packages/ui/src/style.ts`; zero edits to `packages/core`, `packages/sim`, `apps/`, or `pnpm-lock.yaml`).

## Root cause

`CavesLightingPass` previously used pure additive blending (`srcFactor: 'one', dstFactor: 'one'`) and skipped rendering whenever `activeShafts === 0 && activePoints === 0 && !hasBounce`. When diving underground in Fly mode (`-23 m`, `enclosure = 1.0`, `Refs #3346`), backface-culled terrain undersides exposed bright daylight sky (`sceneDepth <= 1e-6`) and distant sunlit surface geometry that an additive-only pass could never darken.

## What changed

1. **Subterranean sky/backface occlusion curve (`packages/render/src/caves-lighting/types.ts`):**
   - Exported `computeSubterraneanSkyVeil(enclosure, depthBelowM)`: returns exact `0` whenever `enclosure <= 0.05` OR `depthBelowM <= 0.5 m` (preserving 100% zero overhead above ground and under surface overhangs `#2135`), ramping smoothly via cubic Hermite to `0.985` inside deep subterranean caverns (`enclosure >= 0.90`, `depthBelowM >= 6 m`).
   - Updated `packCaveLightingUniformsInto` so `shouldDraw` activates whenever `skyVeil > 0.001` even with headlamp OFF and 0 nearby shafts/torches.
2. **Premultiplied-alpha superset blending & `veil` uniform (`packages/render/src/caves-lighting/pass.ts`):**
   - Upgraded both base and specialized pipeline color blend states to `{ srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }` (bit-exact equivalent to additive blending whenever `src.a == 0` above ground, while allowing smooth darkening occlusion underground).
   - Appended `veil: vec4<f32>` (`enclosure, skyVeil, depthBelowM, 0`) at uniform offset `144..147` (`SOA_UNIFORM_FLOATS = 148`, `592` bytes, 16-byte aligned; preserving existing `0..143` layout).
3. **Zero-matrix sky veil & sealed-cavern surface attenuation (`packages/render/src/caves-lighting/caves-lighting.wgsl`):**
   - On open-sky / backface-culled gap pixels (`!hasSurface && !hasShafts`) or distant horizon pixels (`d2 > 129600.0`) when `hasVeil`, immediately returns `vec4<f32>(0.0, 0.0, 0.0, skyVeil)` with zero matrix math (attenuating bright daylight sky > 98% into deep cavern darkness while leaving black test canvases exact `0`).
   - When shafts are active on sky pixels, occludes sky with `veilAlpha = skyVeil` while adding crisp `beamRgb` starwell shafts on top.
   - On exposed surfaces underground (`hasSurface && hasVeil`), attenuates sunlit underside terrain skirts & distant floating surface geometry (`baseDarken`/`farVeil`) and attenuates shallow mouth bounce inside 100% sealed rock (`sealBounceAtten`) so the suit headlamp spotlight cone, torches, and starwell shafts illuminate cavern rock cleanly.
4. **Tests (`packages/render/src/caves-lighting/caves-lighting.test.ts`, `packages/render/src/caves-lighting/pass.browser.test.ts`):**
   - Added Node unit tests pinning `computeSubterraneanSkyVeil` curve, `shouldDraw` gating, premultiplied-alpha blend descriptor, and `veil` uniform packing at offsets `144..147`.
   - Added real Apple Metal 3 WebGPU browser test pinning above-ground no-op, deep-cavern (`-23 m`, `enclosure = 1.0`) bright daylight sky occlusion (`> 90%` reduction), starwell shaft visibility over occluded sky, sunlit underside darkening with headlamp OFF -> crisp illumination with headlamp ON, and `isSoftwareWebGpuAdapter`-guarded warm frame budget.

## Verification & measurements

- `pnpm exec biome check packages/render/src/caves-lighting/`: **4 files checked, 0 issues**
- `pnpm exec tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 checks PASS** (including `wgsl`, `perf-now`, `pr-quality-guards`)
- Node Vitest (`src/caves-lighting/caves-lighting.test.ts`, `src/frame/passes.test.ts`): **2/2 files, 14/14 PASS (`794 ms`)**
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/caves-lighting/pass.browser.test.ts`): **3/3 PASS (`594 ms`, `0` GPU validation errors, `f16=true`, `software=false`, warm frame encode `0.130 ms`)**
