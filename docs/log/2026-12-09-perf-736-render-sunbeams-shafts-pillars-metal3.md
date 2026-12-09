# Session Log — 2026-12-09 — Metal 3 Render Optimization: `ArchSunbeamsPass`, `SunPillarsPass`, `SunShaftsPass`

- **Tool / Model:** Antigravity (`gemini-4-neon-high`)
- **Branch:** `antigravity/perf-736-render-sunbeams-shafts-pillars-metal3` (`Refs #736, #2280`)
- **Disjoint Scope:** `packages/render/src/arch-sunbeams/{sunbeams.wgsl,pass.ts,pass.test.ts}`, `packages/render/src/sun-pillars/{sun-pillars.wgsl,pass.ts,pass.test.ts}`, `packages/render/src/sun-shafts/{pass.ts,pass.test.ts}` (`0` edits to `sunbeams.ts`, `sun-pillars/model.ts`, `sun-shafts/model.ts`, `sun-shafts/sun-shafts.wgsl`, `packages/core`, `index.ts`, `public.ts`, or lockfiles).

## Summary

1. **`ArchSunbeamsPass` (`-44.36%` to `-51.31%` Metal 3 GPU speedup @ `100.0000% <= 1e-3`, `0` NaNs):**
   - Added `override SB_HW_DEPTH: bool = false;` to `sunbeams.wgsl` and specialized the read-only-depth `sharedColorPass` pipeline with `SB_HW_DEPTH: 1` and hardware reversed-Z `depthStencil: { format: SCENE_DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'greater-equal' }`.
   - Eliminates per-fragment `textureDimensions`/`textureLoad(depthTex)` and engages TBDR fixed-function Early-Z rejection for occluded shaft fragments while keeping exact `f32` precision (`maxAbs = 0.000977`, `gt1e3 = 0`).
   - Kept `SB_HW_DEPTH: 0` software `textureLoad(depthTex)` path intact for depthless coalesced and standalone passes; rejected `f16` color/energy quantization (`SB2_hwZ_safeF16`: `gt1e3 = 7,853..11,751`, `< 0.0012 ms` extra gain).
   - Upgraded `arch-sunbeams/pass.ts` to upload only `packed.instances * 32` storage bytes and apply 5-argument `applySharedColorViewport` on both coalesced and standalone fallback passes inside nested `try/finally`.
2. **`SunPillarsPass` (`-8.17%` to `-27.03%` Metal 3 GPU speedup @ `100.0000% <= 1e-3`, `0` NaNs):**
   - Hoisted left-handed camera ray reconstruction from `fs` into `vs` (`@location(0) ray: vec3<f32>`) and replaced the full-screen triangle with a conservative 6-vertex NDC bounding quad projecting a 5x5 spherical grid per active optical feature (vertical pillar, circumzenithal arc, aviation subsun) with automatic full-viewport near-plane fallback and off-frustum culling (`binding 1` visibility expanded to `VERTEX | FRAGMENT`, `draw(6, 1)`).
   - Eliminated per-pixel `inverseSqrt(dirLen2)` and `sqrt(horizLen2)` before culling and added pre-depth tight squared-cosine azimuth, linear `tan(elev)`, and exact elevation window checks before touching `depthTex` (`0` `discard` statements to preserve TBDR tile efficiency; `SP2_discard` regressed `+9.2%..+17.0%`).
   - Preserved both `shader-f16` (`SUN_PILLARS_SHADER_F16_WGSL`) and pure-`f32` fallback (`SUN_PILLARS_SHADER_WGSL`), upgraded coalesced `applySharedColorViewport` to 5 args, and added 5-argument `applySharedColorViewport` on standalone fallback inside nested `try/finally`.
3. **`SunShaftsPass` (Pareto-Optimal Shader + Hygiene Only):**
   - Already optimized with conditional `shader-f16`, `SS_SUN_IN_BOUNDS` specialization, `2x6` unrolled depth bursts, and `inverseSqrt` Mie scattering (`sun-shafts.wgsl` kept untouched).
   - Added `!ctx.frameUniforms` early guard and 5-argument `applySharedColorViewport` on both coalesced and standalone fallback passes in `sun-shafts/pass.ts`, with unit regression coverage in `sun-shafts/pass.test.ts`.

## Apple Metal 3 Measurements (`clock-locked` Interleaved ABBA + `rgba16float` Parity)

### `ArchSunbeamsPass` (`ablate-sun-step1-r2.mjs`, 16 shafts, `readOnlyDepth`)
- **`SB_1440_roDepth` (`2560x1440`):** `0.1529 ms -> 0.0744 ms` (**`-51.31%`**), `nans=0, gt1e3=0, pctOk=100.0000%, maxAbs=0.000977`
- **`SB_1080_roDepth` (`1920x1080`):** `0.1159 ms -> 0.0645 ms` (**`-44.36%`**), `nans=0, gt1e3=0, pctOk=100.0000%, maxAbs=0.000977`
- *(Rejected `SB2_hwZ_safeF16`: `-52.10%` / `-44.40%` at `gt1e3 = 11,751 / 7,853`, `pctOk = 99.91%..99.92%`.)*

### `SunPillarsPass` (`ablate-sun-step1-r2.mjs`, `SP2_vsQuad` vs `origin/main`)
- **`SP_1440_dawn` (`2560x1440`):** `0.1113 ms -> 0.1022 ms` (**`-8.17%`**), `nans=0, gt1e3=0, pctOk=100.0000%, maxAbs=0.000244`
- **`SP_1440_all3` (`2560x1440`):** `0.1124 ms -> 0.0820 ms` (**`-27.03%`**), `nans=0, gt1e3=0, pctOk=100.0000%, maxAbs=0.000244`
- **`SP_1440_away` (`2560x1440`):** `0.0765 ms -> 0.0630 ms` (**`-17.66%`**), `nans=0, gt1e3=0, pctOk=100.0000%, maxAbs=0`
- **`SP_1080_dawn` (`1920x1080`):** `0.0713 ms -> 0.0586 ms` (**`-17.79%`**), `nans=0, gt1e3=0, pctOk=100.0000%, maxAbs=0.000244`
- *(Rejected `SP2_discard` in R1: regressed `+9.22%..+17.01%` on Metal 3 TBDR.)*

### `SunShaftsPass` (`ablate-sun-step1.mjs` & `ablate-sun-step1-r2.mjs`, kept Pareto-optimal)
- R1 `SS1_discard` regressed `+75.28%` on `SS_1440_offscreen` (`0.5015 -> 0.8791 ms`, dynamic-loop SIMD divergence).
- R2 `SS1_inBoundsDisc`: `-3.00%` (`1440_inbounds`), `-3.47%` (`1440_offscreen`), `-2.32%` (`1080_inbounds`) — all `< 5%`.
- R2 `SS2_noDiscOpt`: `-2.53%` (`1440_inbounds`), `-5.22%` (`1440_offscreen`), `+1.12%` (`1080_inbounds`) — sub-5% on primary views. Kept `sun-shafts.wgsl` untouched.

## Compliance

- Conditional `shader-f16` with pure-`f32` fallback preserved, zero `performance.now()` or per-frame heap allocations in `encode()`, 5-argument `applySharedColorViewport` on coalesced and standalone passes inside nested `try/finally`, zero external IP references.
