# 2026-12-10 — Refs #736: Water Surface & Prepass (`water.wgsl`) Apple Metal 3 `shader-f16` Varyings, TBDR Bandwidth & ALU Optimization

- **Tool / Model:** `[antigravity gemini-4-neon-high]` (`render-sky`)
- **Branch:** `antigravity/perf-736-water-metal3-f16-vgpr`
- **Issue:** `Refs #736`

## Summary of Changes

1. **Packed `f16` TBDR fragment varyings (`packages/render/src/water/water.wgsl`):**
   - Packed `PrepassVOut.worldNormal: wvec3` (`-6 B/frag` TBDR interpolation) and `VOut.worldNormal: wvec3` + `VOut.foamInfo: wvec4` (`-14 B/frag`, `80 B -> 66 B`) while keeping `@builtin(position) pos`, `camRelAndAct`, `worldCoordInfo`, `flowDepthCov`, and `oneillBandPhase` strictly in `f32`.
   - Eliminated per-fragment `f32 -> wf16` narrowing casts on `in.worldNormal` and `in.foamInfo` in `evaluateSurfaceDetail`, `evaluatePrepassWaterNormal`, and `fs`.

2. **Mid/far ocean swell, prepass normal & SSR reflection filter optimizations (`packages/render/src/water/water.wgsl`):**
   - In `evaluateMacroSwell`: fused the two `log2()` mip calculations into a single `baseMip = log2(max(distM * 0.0022 * mipScale, 1e-4))` (`mipB = clamp(baseMip - 1.4594316, ...)` using exact `log2(0.0008 / 0.0022)`), and issued both `tA` and `tB` `textureSampleLevel` fetches back-to-back to hide texture latency on Apple Metal 3.
   - In `evaluateSurfaceDetail` & `evaluatePrepassWaterNormal`: hoisted `prepassKind` once across the `55..110 m` overlap band and moved bounded `depthMaskH`, `farCalmH`, `altSwellGainH`, `prepassFlyH`, and `macroAmp` into `wf16` (with `[0, 8]` depth / `[0, 512]` altitude caps preventing `f16` overflow).
   - In `sampleSmoothWaterReflection`: changed return type directly to `wvec3` (eliminating `wvec3 -> vec3<f32> -> wvec3` round-trip), replaced 4-lane vector division `/ wSum` with scalar `invWSum = wf16(1.0) / wSum`, gated screen-edge `smoothstep(0.92, 1.0, edge)` behind `edge > 0.92` (skipping `smoothstep` across 92% of the screen while keeping `< 1e-3` narrow-band precision), and kept ordered `>= 0.0` + `<= 64.0` NaN/Inf clamping.

3. **Native `exp2()`, deferred shore-foam setup & capillary glint cone gate (`packages/render/src/water/water.wgsl`):**
   - Replaced `exp(-x)` with native 1-cycle Metal 3 `exp2(-x * WATER_LOG2E)` (`1.44269504`) in Beer-Lambert transmittance, seabed caustics, and emissive depth glow.
   - Deferred `waveEnergy` and `shoreKindGain` inside `if (depthM < shoreMaxDepth)` so deep-ocean pixels skip shoreline foam setup, moved whitecap `swellSlope = length(N.xy)` / `crestBreak` into `wf16`, and gated capillary micro-glint (`ndh32`) behind `if (distM < 260.0 && ndoth > 0.65)` (`0.65^32 * 1.35 < 2e-6`, skipping `smoothstep` + 5 multiplies outside the glint cone).
   - Kept all depth comparisons, GGX `denom^2` specular, shoreline depth deltas, world coordinates, and `waterHdrClamp` strictly in `f32`.

4. **Unit & parity tests (`packages/render/src/water/pass.test.ts`):**
   - Added WGSL varying/f16/zero-`h`-suffix/deferred-shore checks plus 2,000-sample numerical & IEEE binary16/FTZ parity tests verifying `mipB` single-`log2` (`< 1e-6`), `exp2` identity (`< 1e-6`), SSR edge fade (`< 1e-3`), and `macroAmp` (`< 2e-3`, finite at `1e5` m depth).

## Verification

### Off-GPU checks (passed)
- `pnpm exec biome check --write --vcs-enabled=false packages/render/src/water/` — clean
- `pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json` — clean
- `pnpm --filter @arcward/render exec vitest run --project node --repeats 10 src/water/pass.test.ts src/water/prepass.test.ts src/water/math.test.ts src/water/tiles.test.ts` — passed
- `pnpm check --browser=none --no-shared-browser` — passed
- `node tools/check/src/cli.ts` — `17/17` passed

### Pending `[gpu-lock]` checks (Apple Metal 3)
- `packages/render/src/water/pass.browser.test.ts` on real Apple Metal 3 WebGPU (`shader-f16` compilation + visual parity)
- Paired ABA Apple Metal 3 `pnpm bench` (`macbook-coastal-high`, `macbook-great-bare-high`: `gpu.water`, `gpu.prepass`, `gpu.frame`)
- Full `pnpm install --frozen-lockfile --prefer-offline && pnpm check` on final commit merged with `origin/main`
