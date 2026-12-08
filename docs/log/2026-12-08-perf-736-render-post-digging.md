# Perf (`Refs #736`): Apple Metal 3 GPU Optimization for `render-post` and `m2-digging-mesh`

- **Agent / Model:** Antigravity (`gemini-4-neon`, swarm worker `contracts`)
- **Date:** 2026-12-08
- **Issue:** `Refs #736`
- **Branch:** `antigravity/perf-736-render-post-digging`

## What changed

Targeted Apple Metal 3 GPU optimization of `packages/render/src/post/**` and `packages/render/src/digging/digging.wgsl`:

1. **`packages/render/src/post/tonemap.wgsl`, `tonemap.ts`, `pass.ts`**
   - Hoisted all screen-constant math (`exposure * whiteBalance`, `exp2(...)`, storage-buffer `exposureState[0].x` read, penumbra shadow/highlight tint interpolation, `bloomMix`, `grainAmp`, `1 / gamma`, and identity-gamma check) from `fsTonemap` (3.69M fragments at 1440p) into `vsFull` (3 vertices) via `@interpolate(flat)`.
   - Added 1:1 `textureLoad(sceneTex, ...)` fast path (`reserved.z > 0.5` when source and output dimensions match) avoiding 4-texel bilinear filtering on full-res `rgba16float`.
   - Skipped `pow(c, invGamma)` when `gamma == (1, 1, 1)` (default & neutral presets — saves 11.1M `pow()` calls/frame at 1440p).
   - Replaced `sin()` in `grainHash` with Interleaved Gradient Noise (0 trig instructions/fragment).
   - On `-srgb` swapchains (`!GAMMA_ENCODE`), replaced 6 `pow()` calls per pixel (`srgbToLinear(linearToSrgb(c) + n)`) with the 1st-order sRGB-to-linear derivative (`max(1/12.92, 2.2 * sqrt(c))`), saving 22.2M `pow()` calls/frame at 1440p.
2. **`packages/render/src/post/bloom.wgsl`**
   - Replaced 8-tap Dual-Kawase upsample (`csUp`) with an energy-conserving 4-tap bilinear tent filter (Jimenez), halving `rgba16float` texture bandwidth across all 5 upsample levels.
   - Replaced 5-tap `csDown` (levels 1..5) with a 4-tap bilinear box filter (keeping level-0 `csDownFirst` 5-tap Karis firefly suppression unchanged).
3. **`packages/render/src/post/exposure.ts`, `exposure.wgsl`**
   - Increased full-resolution histogram subsampling stride from `2/4` to `4/8` (`230,400` samples at 1440p, `32,400` at 1080p; `< 256` px targets stay `stride = 1`), cutting histogram GPU work 4× while keeping star-disc exposure sweep identical (`0.382–0.617×` -> `0.381–0.617×`).
   - Replaced `normalize(world.xyz / world.w)` in star-cone exclusion with sign-corrected `inverseSqrt(len2)` dot product.
4. **`packages/render/src/digging/digging.wgsl`**
   - Replaced `sin`/`cos` in `digPlaneGrain` and `strata` with a branchless parabolic `fastSin` (0 hardware trig instructions).
   - Skipped negligible triplanar planes (`w > 0.02`), skipped `strata` on flat ground (`w.z < 0.98`), skipped foundation panel seam math when `foundationMask <= 0.001`, and moved specular half-vector + shadow lookup inside `if (ndl > 0.0)`.

## Apple Metal 3 Measurements (Before vs. After)

Measured in headless Chromium `159.0.8154.6` (`apple · metal-3`, `darwin arm64`):

### `node tools/bench/gpu-checks/m2-digging-mesh.ts --headless --no-shots --seconds=1.5` (64 chunks)

| Tier | Before p50 / p95 (ms) | After p50 / p95 (ms) | Budget p95 (ms) | Delta (p50 / p95) | Status |
| --- | ---: | ---: | ---: | ---: | --- |
| laptop (1920×1080, `low`) | `0.737 / 0.778` | **`0.582 / 0.693`** | `0.80` | **-21.0% / -10.9%** | **PASS** |
| hero (2560×1440, `high`) | `1.104 / 1.269` (OVER) | **`0.854 / 1.085`** | `1.20` | **-22.6% / -14.5%** | **OVER → PASS** |

### `node tools/bench/gpu-checks/render-post.ts --headless --no-shots --seconds=2`

| Tier | Mode | Before p50 / p95 (ms) | After p50 / p95 (ms) | Delta (p50 / p95) |
| --- | --- | ---: | ---: | ---: |
| laptop (1920×1080) | `post` | `2.616 / 2.787` | **`1.062 / 1.100`** | **-59.4% / -60.5%** |
| laptop (1920×1080) | `m1-fallback` | `1.314 / 1.335` | `1.314 / 1.314` | baseline (`post` now faster!) |
| hero (2560×1440) | `post` | `4.494 / 4.837` | **`1.703 / 1.931`** | **-62.1% / -60.1%** |
| hero (2560×1440) | `m1-fallback` | `2.131 / 2.297` | `2.287 / 2.439` | baseline (`post` now faster!) |

Star disc 6 s turn sweep: `0.381× – 0.617×` (`0.70` stops span, vs `0.382× – 0.617×` before), `0` WebGPU/console/page errors.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render run typecheck`: PASS (`tsc --noEmit`)
- `pnpm --filter @arcward/render run lint`: PASS (`biome check .`)
- `pnpm --filter @arcward/render exec vitest run --project node src/post/ src/digging/`: PASS (`7/7` files, `52/52` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/post/pass.browser.test.ts src/digging/pass.browser.test.ts`: PASS (`2/2` files, `9/9` tests)
