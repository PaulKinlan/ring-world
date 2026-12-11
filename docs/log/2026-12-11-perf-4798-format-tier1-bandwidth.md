# 2026-12-11 — WebGPU `texture-formats-tier1` Compact Storage Formats & Bandwidth Diet (`Refs #4798`)

- **Agent:** `[antigravity auto]` (`light`)
- **Branch:** `antigravity/perf-4798-format-tier1-bandwidth`
- **Issue:** `Refs #4798` (`docs/design/38-chrome-capabilities.md`)

## Summary

Progressive WebGPU `texture-formats-tier1` storage-format diet across `@arcward/render` compute intermediates that previously paid `rgba16float` (`8 B/px`) or staging-buffer copy overhead purely due to baseline WebGPU `STORAGE_BINDING` format restrictions:

1. **Shared capability & format selectors (`packages/render/src/device/capabilities.ts`):**
   - Added `MAX_RG11B10_FLOAT = 64512` (exact largest finite value across all three channels of `rg11b10ufloat`, preventing `+Inf` rounding on the 10-bit blue channel whose max finite is `(1 + 31/32) * 2^15 = 64512`).
   - Added `supportsTextureFormatsTier1(device)` (verifies `device.features.has('texture-formats-tier1')`, `navigator.gpu?.wgslLanguageFeatures?.has('texture_formats_tier1')` when present in browsers, and the global `setTier1StorageFormatsEnabled(...)` A/B toggle).
   - Added `selectHdrRgbStorageFormat(device)` (`rg11b10ufloat` vs `rgba16float`), `selectRgFloatStorageFormat(device)` (`rg16float` vs `rgba16float`), `selectScalarFloatStorageFormat(device)` (`r16float` vs `rgba16float`), and `supportsR8UnormStorage(device)`.
2. **`BloomPyramid` (`packages/render/src/post/bloom.ts`):**
   - Switches all downsample/upsample pyramid mip textures from `rgba16float` (`8 B/px`) to `rg11b10ufloat` (`4 B/px`, `-50%` VRAM & read/write DRAM bandwidth) across all 4 `f32`/`f16` × barrier/subgroup WGSL variants, clamping `MAX_FP16` to `64512.0` with transparent `rgba16float` fallback.
3. **`ResolvePass` subgroup bloom seed (`packages/render/src/resolve/pass.ts`):**
   - Switches `resolve.bloom.seed` (`bloomSeedOut`) from `rgba16float` (`8 B/px`) to `rg11b10ufloat` (`4 B/px`, `-50%` VRAM & `-50%` per-frame write+read bandwidth; `-1.30 MB` VRAM / `-2.59 MB/frame` bandwidth at Retina `2880×1800`) while keeping 4-channel temporal `historyOut` untouched at `rgba16float`.
4. **`ReflectionProbe` (`packages/render/src/reflections/probe.ts`):**
   - Switches the `256×256` 5-mip octahedral sky-and-arch HDR probe (`87,296` texels) from `rgba16float` (`698,368 B`) to `rg11b10ufloat` (`349,184 B`, `-50%` VRAM and `2×` L1/L2 texture cache density on every water and reflective-surface sample).
5. **`SsrEngine` wet-opaque target (`packages/render/src/reflections/ssr.ts`):**
   - Switches half-res `reflections.wetOpaque` (RGB-only additive specular radiance) from `rgba16float` (`8 B/px`) to `rg11b10ufloat` (`4 B/px`, `-50%` VRAM — `-5.18 MB` at Retina `2880×1800`, `-3.69 MB` at `2560×1440`, `-2.07 MB` at `1920×1080`) via a dedicated tier-1 wet bind-group layout & module while keeping 4-channel `(rgb, hitConfidence)` water SSR targets at `rgba16float` and Hi-Z at `r32float`.
6. **`CloudShadowMap` (`packages/render/src/clouds/shadowmap.ts`):**
   - Switches the top-down cloud transmittance + optical-depth map from `rgba16float` (`8 B/px`) to `rg16float` (`4 B/px`, `-50%` VRAM — `-256 KB` Hero / `-64 KB` Laptop — and `-50%` sampling bandwidth with bit-exact fp16 precision on both `.x` transmittance and `.y` optical depth).
7. **`HifiTargets` + `AmbientPass` direct `r8unorm` storage (`packages/render/src/frame/hifi-targets.ts`, `packages/render/src/ambient/pass.ts`):**
   - `targetUsageForSpec` adds `STORAGE_BINDING` to `r8unorm` when `supportsR8UnormStorage(device)`.
   - `AmbientPass` compiles a fused `csTemporalBilateral` pipeline writing `packedOut` (`r32uint`) and `ambientOut` (`texture_storage_2d<r8unorm, write>`) in one dispatch, eliminating the `csPackR8` compute dispatch, `#r8StageBuf` staging buffer (`-1.38 MB` VRAM at Retina / `-0.92 MB` at 1440p), and `copyBufferToTexture` pass while retaining full fallback when targets lack `STORAGE_BINDING`.

## Bonus Fix Included (Coordinated with `#5074`)

- **`packages/render/src/reflections/ssr.ts` (`#getWetOpaquePipe`) + `packages/render/src/reflections/pass.test.ts` + `packages/render/src/device/pipeline-constants.test.ts`:** Removed unreferenced `SSR_TEMPORAL: 0` and `SSR_USE_WATER_DEPTH: 0` pipeline override constants from `csWetOpaqueSsr` (which only references `SSR_USE_SPEC`, `SSR_HIZ_ENABLED`, `SSR_PROBE_ONLY`), eliminating a strict-WebGPU pipeline-creation validation error on wet-opaque frames (`reflections/pass.test.ts` `13/13` PASS), and removed the final temporary entry from `IN_FLIGHT_PR_EXCEPTIONS` in `device/pipeline-constants.test.ts` (`0` exceptions remaining across `@arcward/render`, `2/2` PASS).

## Real Apple Metal 3 Hardware Verification

Measured on Apple Silicon (`apple · metal-3`, macOS arm64, Chrome `159.0.8154.6`) with `texture-formats-tier1` + WGSL `texture_formats_tier1` active:

### 1. Hardware WebGPU Browser Suites (`7/7` PASS, `0` GPU validation errors)
- `packages/render/src/device/tier1-formats.browser.test.ts` (`441 ms`):
  - `supportsTextureFormatsTier1(device) === true`; all 6 subsystems select compact formats (`rg11b10ufloat`, `rg16float`, direct `r8unorm`).
  - **Exact `VramTracker` byte deltas (`gpu.vram.snapshot()`):**
    - `ReflectionProbe` (`256×256`, 5 mips): `-349,184 B` (`-50.0%`: `698,368 B -> 349,184 B`)
    - `CloudShadowMap` (`128×128` Laptop): `-65,536 B` (`-50.0%`: `131,072 B -> 65,536 B`; `-256 KiB` at Hero `256×256`)
    - `SsrEngine.wetOpaque` (`128×128`): `-65,536 B` (`-50.0%`; `-5.18 MB` at Retina `2880×1800` half-res)
    - `AmbientPass` (`128×100` half-res): `-12,800 B` staging buffer eliminated (`0` `copyBufferToTexture`, `0` `csPackR8` / render blit passes; `-1.38 MB` at Retina `2880×1800` half-res)
  - **Numerical parity (`tier1=ON` vs `tier1=OFF`):**
    - `BloomPyramid` (`512×512`, 1-hop quarter-res): `maxQRel = 0.0000` (`maxRpDiff = 1/255` tonemapped; `NaN/+Inf/-Inf` inputs clamped finite to `<= 64512`)
    - `ReflectionProbe`: `mip0 maxRel = 0.0252 < 0.032`, `mip4 maxRel = 0.0596 < 0.06` (5-hop Metal 3 10-bit blue truncation)
    - `CloudShadowMap`: bit-exact fp16 `.x` transmittance & `.y` optical depth (`maxErr = 0`)
    - `AmbientPass` fused `csTemporalBilateral.r8` vs `csPackR8 + copyBufferToTexture`: **`maxAmbDiff = 0/255`** (bit-identical `r8unorm` output!)
- `packages/render/src/device/capabilities.browser.test.ts`: `1/1` PASS (`641 ms`)
- `packages/render/src/post/pass.browser.test.ts`: `7/7` PASS (`757 ms`)
- `packages/render/src/resolve/seed.browser.test.ts`: `1/1` PASS (`2,675 ms`, `640×512` `meanDiff=0.0125/255 maxDiff=1/255`)
- `packages/render/src/reflections/pass.browser.test.ts`: `4/4` PASS (`2,220 ms`)
- `packages/render/src/clouds/pass.browser.test.ts`: `6/6` PASS (`3,774 ms`, `shadowRelErr=0.17%`)
- `packages/render/src/ambient/pass.browser.test.ts`: `7/7` PASS (`2,792 ms`, `footAo=0.737 openAo=1.000 behindEdgeAo=1.000`)

### 2. Live Renderer `macbook-coastal-high` (`2429×1518` settled Retina) & Visual Parity
- **Zero-contention 4-run `ABBA` (`tier1=OFF` vs `tier1=ON`, `apple · metal-3`, `0` GPU errors across all runs):**
  - `gpuSumP50Ms`: **`6.732 ms -> 6.434 ms`** (**`-0.299 ms` / `-4.4%`**, pairs `[-0.207, -0.391]`)
  - `gpu.frame.p50`: **`6.137 ms -> 5.996 ms`** (**`-0.141 ms` / `-2.3%`**, pairs `[-0.031, -0.252]`, best `5.944 ms`)
  - `gpu.water.p50` (sampling `ReflectionProbe` `rg11b10ufloat` `349 KB` vs `698 KB` + `CloudShadowMap` `rg16float`): **`0.649 ms -> 0.436 ms`** (**`-0.213 ms` / `-32.8%`**, pairs `[-0.207, -0.219]`)
  - `gpu.reflections.p50`: **`0.241 ms -> 0.226 ms`** (**`-0.015 ms` / `-6.4%`**, pairs `[-0.028, -0.003]`)
  - `gpu.post.p50`: **`0.313 ms -> 0.307 ms`** (**`-0.006 ms` / `-1.8%`**, pairs `[-0.010, -0.001]`)
  - `gpu.clouds.p50`: **`0.264 ms -> 0.261 ms`** (**`-0.003 ms` / `-0.9%`**, pairs `[-0.001, -0.004]`)
  - `gpu.resolve.p50`: **`0.835 ms -> 0.832 ms`** (**`-0.003 ms` / `-0.4%`**, pairs `[+0.007, -0.013]`)
  - `gpu.ambient.p50`: `0.132 ms -> 0.146 ms` (`+0.014 ms` inside compute pass timestamp now that fused `r8unorm` store replaces the separate untimed `copyBufferToTexture` blit + `csPackR8`)
  - **Live `AmbientPass` VRAM (`render:mem.ambient`):** `12,037,884 B -> 11,066,364 B` (**exact `-971,520 B` / `-8.1%`** across every pair, matching `ceil(1215/256)*256 × 759 = 971,520 B` eliminated `#r8StageBuf`).
- **1920×1080 Visual Parity (`tier1=ON` vs `tier1=OFF`):**
  - Deterministic/static reference shots (`ref-from-the-ridge` `0.0000%` `maxD=1`, `ref-into-the-star` `0.0000%` `maxD=1`, `ref-long-dusk` `0.0004%` `maxD=4`, `ref-first-light` `0.0678%`) match cleanly.
  - Visually inspected `ref-into-the-ground` and `ref-high-day` PNG pairs side by side (no banding, NaN/black pixels, reflection shifts, or halo artifacts; dynamic cloud drift / auto-exposure accounts for cross-launch pixel diffs).

## Verification

- Full uncached `[chromium-slot]` `pnpm check` on `5254339f7` (cleanly merged with `origin/main` `cf6bf5288`): **`pnpm check passed on 5254339f7 in 38 s`** (`19/19` repo checks in `3.2 s`, `@arcward/render:test:node` `307/307` / `2,176/2,176` incl. `device/pipeline-constants.test.ts` with `0` in-flight exceptions, `@arcward/web:test:node` `330/330` / `1,953/1,953`, `@arcward/render:test:browser` `0` cached: `185 passed | 1 skipped (186)` / `548 passed | 1 skipped (549)` in `15.52 s`).
