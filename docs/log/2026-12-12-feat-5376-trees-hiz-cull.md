# Log: Next-Gen WebGPU Prototype #2B — Wire Reversed-Z Hi-Z Occlusion Culling into `TreePass` (`#5376`)

- **Date:** 2026-12-12
- **Refs:** `#5376`, `#5374`
- **Research & Design:** [`docs/reviews/2026-12-12-nextgen-webgpu-rendering-research.md`](../reviews/2026-12-12-nextgen-webgpu-rendering-research.md) (Prototype #2 Slice 2b), [`packages/render/src/hiz/pyramid.ts`](../../packages/render/src/hiz/pyramid.ts)
- **Branch:** `antigravity/feat-5376-trees-hiz-cull`

## Summary of Changes

Wired our reversed-Z conservative `min` Hi-Z occlusion pyramid (`packages/render/src/hiz/`) into `TreePass` compute culling (`100%` disjoint inside `packages/render/src/trees/**`):

1. **[`packages/render/src/trees/hiz-cull.ts`](../../packages/render/src/trees/hiz-cull.ts)** (`313` LOC `<= 600`):
   - Defines `TreeHiZSource`, `TREE_CULL_CONFIG_BYTES = 192` (`12 x vec4`), `computeTreeCamRelAabb` (strictly conservative ring-curved AABB enclosing crown `radiusM`, `boundRadiusM`, wind sway slack, `#5432` subterranean root-collar skirt `-max(1.0, 0.15 * heightM)`, and Band-2 impostor spheres), `packTreeCullHiZConfig`, `writeTreeCullConfig`, `createFallbackHiZTexture` (`1x1` `r32float` `0.0` reversed-Z sky fallback), `createTreeCullBindGroupLayout`, `createTreeCullBindGroup`, and `readVisibleTreeCountsFromCounters`.
2. **[`packages/render/src/trees/cull.wgsl`](../../packages/render/src/trees/cull.wgsl)**:
   - Composes `HIZ_OCCLUSION_WGSL` (`isAabbOccludedByHiZ`) via `buildTreeCullShaderWgsl` and adds `@group(0) @binding(11) var hizTex: texture_2d<f32>` plus `hizControl: vec4<u32>` and `hizTuning: vec4<f32>` inside `CullConfig`.
   - Adds `isTreeOccludedByHiZ` supporting both current-frame `frame.viewProj` and reprojected `frame.prevViewProj` (with a `|ndc| > 0.98` edge-straddling guard so rapid camera turns never pop), short-circuiting with `0` extra texture reads whenever Hi-Z is unbound or disabled.
3. **[`packages/render/src/trees/pass.ts`](../../packages/render/src/trees/pass.ts)** (`2772` LOC `<= 2782` frozen cap):
   - Exposes `TreePassOptions.hizCull`, `setHiZCullEnabled`, `hizCullEnabled`, `setHiZPyramid`, and `readVisibleCounts`.
   - Manages the `1x1` sky fallback texture cleanly across `init()` / `destroy()` and rebuilds `#cullBindGroup` only when the bound Hi-Z view actually changes (`0` steady-state per-frame allocations).
4. **Tests:**
   - Added [`hiz-cull.test.ts`](../../packages/render/src/trees/hiz-cull.test.ts) (Node unit tests covering ring-curved AABB conservation, 192-byte config packing/sanitization, shader composition, and fallback texture lifecycle).
   - Updated [`pass.browser.test.ts`](../../packages/render/src/trees/pass.browser.test.ts) manual `cull.wgsl` bind groups to match binding 11 and 192-byte `CullConfig`.
   - Added [`hiz-cull.browser.test.ts`](../../packages/render/src/trees/hiz-cull.browser.test.ts) (WebGPU integration test rasterizing a 34 m stone occluder ridge, building `createHiZPyramid`, and asserting behind-ridge occluded trees drop out while foreground & ridge-peeking trees remain `100%` intact with `< 0.05%` pixel diff and zero GPU validation errors).

## Verification

- **Part-1 off-GPU check (`TURBO_FORCE=true pnpm check --strict --browser=none`):** pending below.
- **Part-2 Metal 3 WebGPU verification (`[chromium-slot]`):** queued behind `@ui-craft` -> `@render-trees` -> `@render-terrain` -> `@render-sky` -> `@player-controller`.
