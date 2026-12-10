# 2026-12-10 — Metal 3 `shader-f16` Expansion for `system-space`, `echo-stones`, and `chord-arc` (`Refs #736`)

- **Agent / tool:** Antigravity (`render-terrain`)
- **Branch:** `antigravity/perf-736-space-echostones-chordarc-f16`
- **Issue:** `Refs #736` (Apple Silicon / Metal 3 half-precision WGSL register-pressure & varying-bandwidth reduction)

## What changed

### 1. `packages/render/src/system-space/` (`pass.ts`, `system-space.wgsl`, `system-space.test.ts`)
- Extended `SS_F32_TYPES_WGSL` / `SS_F16_TYPES_WGSL` aliases with `ssvec2` and `ssvec4` (`vec2<f16>` / `vec4<f16>` when `shader-f16` is enabled, `f32` fallback with zero literal `h` suffixes).
- Added Metal 3 fast-math-safe ordered hue-preserving `ssSafeF16Vec3(rgb, maxVal)` (`<= 64.0`, mapping `NaN`/negative to `0.0` and scaling `> maxVal` by peak).
- Expanded half-precision ALU across `valueNoise2` (Hermite blend in `ssvec2`/`ssf16`, keeping `floor` and `hash21` in `f32`), `starfieldColorH` (ecliptic + bright star tinting in `ssvec3`/`ssvec2`), `shadowOcclusionH`, `shadeRingHit` (open-ring & O'Neill exterior hulls, Option B backlit window strips, and interior day/night shading returning `ssvec4`), `shadeOneillEndcap`, `traceOneillMirrors`, `shadeShadowPlateHit`, `fs` front-to-back compositing (`colorH`, `transH`, `bgStarColH`, coronal streamer shading, gate/arc glow sums), and `fsBeacon`.
- Kept orbital coordinates, ray-sphere/cylinder/end-cap/mirror intersections, `safeNormalize2`/`safeNormalize3`/`safeAtan2`, `exp2(log2(max(mu, 1e-6)) * 0.55)`, `rayPointGlow`, `vsBeacon` projection, and `clampSystemSpaceHdr` strictly in `f32`.
- Worst-case `f16` intermediates stay `<= 4096 << 65504`.

### 2. `packages/render/src/echo-stones/` (`pass.ts`, `echo-stones.wgsl`, `pass.test.ts`, `pass.browser.test.ts`)
- Extended `ES_F32_ALIASES` / `ES_F16_ALIASES` with `es_v2` and `es_v4`.
- Tightened `echoSafeF16Vec3` to a hue-preserving `<= 64.0` clamp so worst-case `albedo * sunCol * 1.85 <= 7578 << 65504` (zero `f16` overflow under extreme star radiance).
- Packed `MonoVOut` (`worldNormal: es_v3`, `emissive: es_v3`, `specParams: es_v2`) and `RingVOut` (`ringParams: es_v4`) while keeping `clipPos`, `camRelPos`, `albedo`, `localUv`, and `preGlow` in `f32`.
- Moved `fsMonolith` Blinn-Phong (`ndh2..ndh32`, `specLobe`, `specAmt`), grazing Fresnel `rimAmt`, and hemisphere/direct/emissive lighting onto `es_f`/`es_v3` (keeping `N`/`L`/`V`/`H` normalization, `distSq`, `ambientAt`, `shadowAt`, and `clampEchoHdr` in `f32`).
- Replaced the 3 `exp()` calls in `fsPulseRing` with native `exp2(-min(..., es_f(40.0)))` in `es_f`.

### 3. `packages/render/src/chord-arc/` (`pass.ts`, `chord-arc.wgsl`, `pass.test.ts`, `pass.browser.test.ts`)
- Extended `CA_F32_ALIASES` / `CA_F16_ALIASES` with `ca_vec2` and `ca_vec4`.
- Packed `VOut.color: ca_vec3` and converted `caRegimeColor` to `ca_f`/`ca_vec3` (clamping `altNorm <= 16.0`).
- Converted `fs` ribbon cross-section (`core`, `sheath`, `dashPulse`, `endFade`), apex diamond/halo reticle, landing target rings, `safeAlphaH`, `energyH`, and `col * energyH` to `ca_f`/`ca_vec3` (worst-case `<= 1024 << 65504`) while keeping `cylinderCamRelPos`, `cylinderRotateNormal`, `CA_HW_DEPTH` reversed-Z depth occlusion, `phase = timeS * pulseHz`, and `clampChordArcHdr` strictly in `f32`.

## Tests & Verification

### Off-GPU checks (prior to `[gpu-lock]` browser pass)
- `pnpm exec biome check` on `system-space/`, `echo-stones/`, `chord-arc/`: PASS (`0` warnings, `0` fixes).
- `pnpm --filter @arcward/render run typecheck`: PASS (`0` errors).
- `pnpm --filter @arcward/render exec vitest run --project node --repeats 10 src/system-space/system-space.test.ts src/echo-stones/pass.test.ts src/echo-stones/workbench.test.ts src/chord-arc/pass.test.ts`: PASS (`4 passed (4)` files, `36 passed (36)` tests x10).
- `node --experimental-strip-types tools/check/src/cli.ts`: PASS (`17/17` repo checks including `wgsl`).
- `pnpm check --browser=none`: PASS on `351ae6235` in `13 s` (`17/17` repo checks, `@arcward/render` lint/typecheck/build/`test:node`, `@arcward/web` typecheck/build/`test:node`).

### Real GPU / Chromium WebGPU check (`[gpu-lock]`, Apple Metal 3 `shader-f16`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/system-space/pass.browser.test.ts src/echo-stones/pass.browser.test.ts src/chord-arc/pass.browser.test.ts`: PASS (`3 passed (3)` files, `7 passed (7)` tests in `2.17 s`, `0` WebGPU validation errors):
  - `src/system-space/pass.browser.test.ts` (`3/3`, `600 ms`, `usingF16=true`): `gpu.system-space laptop (1920x1080) p50=0.1603 ms p95=0.8048 ms`, `hero (2560x1440) p50=0.3113 ms p95=0.3128 ms`, O'Neill Option A/B + solar mirrors + whole-ring + reduced-motion `0` diff PASS.
  - `src/echo-stones/pass.browser.test.ts` (`3/3`, `671 ms`, `usingF16=true`): 48-instance frame `best=0.105 ms` (`normalised=0.105 ms`, budget `0.30 ms`), 4-timbre monoliths + `exp2` pulse rings + reversed-Z occlusion + reduced-motion `maxDiff=0` PASS.
  - `src/chord-arc/pass.browser.test.ts` (`1/1`, `660 ms`, `usingF16=true`, `lastUsedF16=true`): 31-segment ballistic ribbon + apex + landing target ring + reversed-Z occlusion + reduced-motion `0`-byte upload PASS.
- Full `pnpm check`: verified on merged HEAD (see PR comment).
