# 2026-12-12: Multi-Mip Reversed-Z Conservative Min Hi-Z Occlusion Pyramid (`Refs #5376, Refs #5374`)

Built a standalone GPU-driven multi-mip conservative `min` Hi-Z occlusion pyramid under `packages/render/src/hiz/**` implementing Technique 2 of `docs/reviews/2026-12-12-nextgen-webgpu-rendering-research.md`, strictly disjoint from `packages/render/src/frame/**` and existing passes until downstream culling passes consume it.

## Summary of Changes

- `packages/render/src/hiz/cull-math.ts` (`303` LOC):
  - `computeHiZMipCount(width, height)` and `hizMipExtent(srcWidth, srcHeight, mip)` matching WebGPU's half-res-to-`1x1` floor mip pyramid dimensions (`960x540 -> 1x1` = `10` mips for `1920x1080`).
  - `selectHiZMipLevel`, `projectAabbToScreenRect`, `isReversedZAabbOccluded` (`zBoxMax < minFootprint(zHiz) - biasEpsilon`, `hiz <= 0` sky never occludes, near-plane / `clip.w <= nearWEpsilon` corners return `forceVisible = true`), `reduceMinReversedZCpu`, `sampleCpuHiZMin`, and reusable WGSL helper `HIZ_OCCLUSION_WGSL` (`isAabbOccludedByHiZ`).
- `packages/render/src/hiz/pyramid.wgsl` (`95` LOC) & `packages/render/src/hiz/pyramid.ts` (`431` LOC):
  - `createHiZPyramid(device, opts?)` creating a persistent single `r32float` mipmapped texture + per-mip `GPUTextureView`s + 256-byte-aligned static uniform buffer + cached bind groups (`0` allocations per `encode()` frame once sized).
  - Subgroup-accelerated (`enable subgroups;` `subgroupShuffleXor(..., 1u/16u)` over `16x4` workgroups, `0` workgroup barriers) fused `depth -> mip0 + mip1` compute pass via `deviceSupportsSubgroup32(device)` when `srcWidth`/`srcHeight` are multiples of 4, plus portable `var<workgroup> quadTile` fallback and `2x2` / odd-dimension-safe `3x3` conservative border reduction (`csHiZFromDepth` & `csHiZDownsample`).
- `packages/render/src/hiz/index.ts` (`17` LOC): package-internal barrel exports.
- Tests:
  - `packages/render/src/hiz/pyramid.test.ts` (`92` LOC): CPU mip sizing, odd `5x5` border `3x3` non-leakage across every hole coordinate, near-plane / sky / grazing / occluded AABB checks, WGSL snippet validation.
  - `packages/render/src/hiz/pyramid.browser.test.ts` (`336` LOC): real WebGPU GPU vs CPU mip parity across odd (`17x11`) and even (`64x64`) dimensions for both subgroup and `forcePortable` paths, end-to-end `isAabbOccludedByHiZ` compute culling test, and `1920x1080` Metal 3 GPU timestamp budget assertion (`< 0.20 ms`).

## Measurements & Verification

- **Apple Metal 3 WebGPU (`1920x1080`, 10 mips `960x540 -> 1x1`, `subgroups=true`):**
  - `[hiz-pyramid] 1920x1080 (10 mips, subgroups=true) Metal 3 GPU median=0.0429 ms (budget=0.2000 ms)` (GPU timestamp queries across 5 warm runs after warmup, `4.66×` under budget, zero validation errors).
  - Exact CPU parity (`reduceMinReversedZCpu`) verified across both odd (`17x11`) and even (`64x64`) dimensions for both `subgroups=true` and `forcePortable: true`, plus `isAabbOccludedByHiZ` GPU compute occlusion verification (`[1, 0, 0, 0]`).
- `packages/render/src/hiz/pyramid.test.ts`: `4/4` Node tests pass (`3 ms`).
- `packages/render/src/hiz/pyramid.browser.test.ts`: `2/2` Chromium/Metal 3 tests pass (`41 ms`).
- `tools/check/src/cli.ts`: `21/21` repo checks/ratchets pass (`wgsl` clean, `dead-code` clean, all `.ts` files `17..431 <= 600` LOC).
