# 2026-12-15 — Fix iOS Safari WebGPU `fsTonemap` `vec4<f16>` output mismatch (`#6523`)

- **Issue:** `#6523` (`Refs #5297, #5609`, `found,bug,size-S`)
- **Role:** `[antigravity m4-bundle]`
- **Branch:** `antigravity/fix-6523-tonemap-f32-output`

## Root Cause

On iPhone Safari iOS WebGPU (`gpu=apple`, `quality=low`, `hasShaderF16=true`, standard `'bgra8unorm'` canvas swapchain), production telemetry recorded:

- `1x`: `GPU uncaptured: pipeline creation - color target pixel format(0) for location(80) is incompatible with shader output data type of 19`
- `3x`: `GPU uncaptured: setPipeline: invalid RenderPipeline`

Decoding against Apple Metal SDK headers:
- `MTLDataTypeHalf4 = 19` (`vec4<f16>`)
- `MTLPixelFormatBGRA8Unorm = 80` (`'bgra8unorm'`)
- `MTLPixelFormatInvalid = 0` (WebKit `RenderPipeline.mm` swapped `location` `0` and `pixelFormat` `80` in the diagnostic string)

Across all `943` files in `packages/render/src/` (plus `apps/web/src/` and sibling `packages/*/src/`), `packages/render/src/post/tonemap.wgsl:168` (`fn fsTonemap(in: VertexOut) -> @location(0) vec4<tf16>`) is the only `@fragment` shader whose `@location(...)` output returns `vec4<f16>` when `shader-f16` is enabled (`POST_TONEMAP_F16_WGSL` in `packages/render/src/post/tonemap.ts:175-184, 668-674`, introduced in `#5297` commit `4b32c0888`). Additionally, `PostToneMapStage` had no `f16 -> f32` fallback if `POST_TONEMAP_F16_WGSL` pipeline or shader compilation failed.

## Changes

1. `packages/render/src/post/tonemap.wgsl`: change `fsTonemap` return signature back to `-> @location(0) vec4<f32>` and cast only at the final `return`, preserving all internal `tf16`/`tvec3` FP16 ALU/SFU optimizations from `#5297`.
2. `packages/render/src/post/tonemap.ts`: add `f16 -> f32` (`POST_TONEMAP_WGSL`) fallback in `PostToneMapStage` when `POST_TONEMAP_F16_WGSL` shader or pipeline creation fails (sync or async), staying within the `926`-LOC `god-files` ratchet.
3. `packages/render/src/post/tonemap.test.ts`: update the `#5297` WGSL guard for `-> @location(0) vec4<f32>` output with internal `tf16`/`tvec3`, add unit coverage for `PostToneMapStage` `f16 -> f32` fallback, and add a `.wgsl` guard across `packages/render/src/` blocking future `@fragment` `vec4<f16>`/`vec4<tf16>` outputs.

## Verification

- `pnpm --filter @arcward/render exec vitest run src/post/tonemap.test.ts`: `1/1` file (`18/18` tests) passed (`packages/render/src/post/tonemap.ts` `921` LOC `<= 926` `god-files` ratchet).
- Stage 1 off-GPU `pnpm check --strict --browser=none`: pending on current head.
- Stage 2 full check (including browser tests on `[chromium-slot]`): pending.
