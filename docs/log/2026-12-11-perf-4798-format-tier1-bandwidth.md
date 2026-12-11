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

## Real Apple Metal 3 Hardware Verification

Pending `[gpu-lock]` acquisition — will record exact Chrome 159 / Apple Metal 3 `tier1-formats.browser.test.ts` A-vs-B parity + VRAM byte deltas, paired `ABBAABBA` timing, and `1920×1080` visual parity checks here before marking Ready.
