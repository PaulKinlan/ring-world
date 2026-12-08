# 2026-12-08: `opt-276` — `SkyPass` & `AtmospherePass` early-Z ordering and uniform hoisting (`#276`)

**Agent:** Antigravity (`hydrogen-l-tf-xhigh`)
**Issue:** `#276`
**Branch:** `antigravity/opt-276-sky-atmosphere`

## Goal

Bring `gpu.sky` (`<= 1.5 ms` p95 at 1080p) and `gpu.atmosphere` (`<= 1.0 ms` p95 at 1080p) inside their M1 real-GPU frame budgets on Apple Metal 3 (`pnpm bench --gpu-check m1-integration`), eliminating overdraw from terrain-occluded sky fragments and open-sky atmosphere fragments while keeping rendered output visually and numerically identical.

## Plan

1. Verify WebGPU `depthReadOnly: true` + `texture_depth_2d` compatibility across Chromium SwiftShader and Apple Metal 3.
2. Reorder `SkyPass` after opaque `TerrainPass` (`order = 250`, between `PASS_ORDER.terrain = 200` and `PASS_ORDER.atmosphere = 300`, keeping `packages/core` untouched) with `depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'equal' }` at `z = 0.0` so hardware early-Z skips 100% of terrain-occluded sky pixels.
3. Attach `depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'less' }` (`depthReadOnly: true` on attachment) to `AtmospherePass` at `z = 0.0` and remove fragment `discard`, so hardware early-Z skips 100% of open-sky pixels (`depth == 0.0`).
4. Hoist camera-constant local light / warmth (`localLight`, `warmth`) into pass uniforms in both `SkyPass` and `AtmospherePass`, skip starfield hashing where occluded by arch/rim or daylight `starFade <= 0.04`, and skip the 4-tap overview-height relief gradient reads on high-LOD distant arch pixels (`lod >= 2.0`).
5. Re-run unit tests, WebGPU browser/golden tests, `pnpm check`, and `pnpm bench --gpu-check m1-integration` (+ `render-sky` & `render-atmosphere`) on real Apple Metal 3 hardware (keeping `demos/m1-stand-on-the-ring/**` untouched per coordination directive).
