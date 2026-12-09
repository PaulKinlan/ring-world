# PostPass Phase 2 Metal 3 & `#5060` `autoExposure: false` Timestamp Fix

**Agent:** `[antigravity hydrogen-l-tf-high]` (`ui-craft`)  
**Refs:** `#736`, `#2280`, `#5060`  
**Branch:** `antigravity/perf-736-render-post-phase2-metal3`  
**Date:** 2026-12-09  

## What Changed (`packages/render/src/post/**` ONLY)
1. **Fixed `#5060` / `#2280` `PostPass` `autoExposure: false` Apple Metal 3 TBDR Timestamp Overlap (`tonemap.ts`, `tonemap.wgsl`, `pass.test.ts`, `pass.browser.test.ts`):**
   - **Root cause:** When `autoExposure === false`, `ExposureStage` is skipped and nothing writes `exposureState`. Because `sceneTex` (binding 2) and `bloomTex` (binding 3) had `FRAGMENT`-only visibility, `vsFull` had zero producer dependency in the command encoder, letting Apple Metal 3 TBDR start `tonemap`'s vertex stage (and its `beginRenderPass` timestamp) concurrently with upstream passes (`gpu.scene` / `ResolvePass` / `BloomPyramid`), inflating `gpu.post` by the full upstream pass cost (`2.53x–4.30x`).
   - **Fix:** Granted `GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT` visibility on `sceneTex` and `bloomTex` in `PostToneMapStage`, and added a single-vertex (`vi == 0u`) `textureLoad(sceneTex, (0, 0))` (+ `bloomTex` when `bloomMix > 0.0`) fence in `vsFull` guarded strictly by `params.exposureBloom.w <= 0.5`. Adds `0` texture fetches on the default `autoExposure: true` fast path and zero extra GPU pipeline bubbles when `autoExposure: false`.
2. **Bit-Exact `1440p` Shader Trim (`tonemap.wgsl`, `bloom.wgsl`):**
   - Hoisted `sceneMax = sceneDims - 1` from `fsTonemap` to flat vertex outputs in `vsFull` (`@location(5) sceneMaxLift`), removing `3.69M` per-fragment `textureDimensions(sceneTex, 0)` queries at `1440p` while preserving `if (sceneDims.x > 0 && sceneDims.y > 0)`.
   - Added default `lift = 0, gain = 1` identity bypass (`hasLiftGain`) and fused `fma(c, gainMinusLift, lift)` when non-identity (`@location(6) gainMinusLift`).
   - Pre-scaled `LUMA_WEIGHTS * k` (`lk`) once ahead of the 4 Karis taps in `bloom.wgsl` (`csDownFirst`).
   - Note: As confirmed in `docs/log/2026-12-09-metal3-post-resolve-audit.md`, `PostPass` at `2560x1440` reads/writes `~74 MB/frame` (~`170 GB/s`), so remaining frame-time drops require changing `RENDER_TARGETS` formats in `packages/core` (out of scope for a single-folder PR).

## Apple Metal 3 Measurements & Parity

### 1. Clock-Locked Producer -> `PostPass` Isolation (`probe-post-abba.mts`, un-vsynced `n = 20`)
| Resolution & Mode | Before (`post.html` vsync) | After (`probe-post-abba.mts`, `producer -> post`) | `producer` p50 | `wallMs` p50 |
| --- | ---: | ---: | ---: | ---: |
| `2560x1440` `auto=true, bloom=1` | `0.436 ms` | **`0.531 ms`** | `0.973 ms` | `2.200 ms` |
| `2560x1440` `auto=false, bloom=1` | `1.104 ms` (`2.53x` overcount) | **`0.518 ms`** (`-0.013 ms` vs auto) | `0.948 ms` | `2.030 ms` |
| `2560x1440` `auto=true, bloom=0` | `0.471 ms` | **`0.285 ms`** | `0.948 ms` | `1.845 ms` |
| `2560x1440` `auto=false, bloom=0` | `0.674 ms` | **`0.272 ms`** (`-0.013 ms` vs auto) | `0.948 ms` | `1.795 ms` |
| `1920x1080` `auto=true, bloom=1` | `0.244 ms` | **`0.294 ms`** | `0.536 ms` | `1.430 ms` |
| `1920x1080` `auto=false, bloom=1` | `0.731 ms` (`3.00x` overcount) | **`0.278 ms`** (`-0.016 ms` vs auto) | `0.535 ms` | `1.385 ms` |
| `1920x1080` `auto=true, bloom=0` | — | **`0.163 ms`** | `0.535 ms` | `1.220 ms` |
| `1920x1080` `auto=false, bloom=0` | `0.606 ms` (`4.30x` overcount) | **`0.148 ms`** (`-0.015 ms` vs auto) | `0.535 ms` | `1.140 ms` |

### 2. Paired In-Frame `1440p` ABBA Ablation & Bit-Exact Parity (`ablate-post-1440p.mts`, `n = 16`)
- **`bgra8unorm` parity (`14,745,600` bytes):** **`bitDiffs = 0` (`maxDiff = 0`, 100% bit-exact)**
- **ToneMap standalone (`2560x1440`):** `tm0_base = 0.8336 ms` -> `tm1_opt = 0.8159 ms` (**`-2.12%`**)
- **Bloom `csDownFirst` (`640x360`):** `bloom_8x8_base = 0.1222 ms` (`bloom_16x8_lk = 0.1215 ms`, `bloom_8x4_lk = 0.1216 ms`; kept `(8, 8, 1)` + `lk` pre-scale)

### 3. Workbench GPU Check (`node tools/bench/gpu-checks/render-post.ts --no-shots --seconds=2`)
- `laptop (1920x1080)`: `post = 0.360 / 0.490 ms` vs `m1-fallback = 0.404 / 0.678 ms` (`59.9 fps`)
- `hero (2560x1440)`: `post = 0.579 / 1.340 ms` vs `m1-fallback = 0.642 / 0.983 ms` (`59.9 fps`)
- Star disc sweep (`359` samples): `0.267x – 0.436x` (`0.70 stops span`), `Errors reported: none`

## Verification Checks (Post-Final-Edit)
- `pnpm biome check .` (`@arcward/render`, `562` files): **PASS (`0` warnings/errors)**
- `pnpm --filter @arcward/render typecheck` (`tsc --noEmit`): **PASS**
- `pnpm --filter @arcward/render exec vitest run --project node src/post/`: **4/4 files (`47/47` tests) PASS (`200ms`)**
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/post/pass.browser.test.ts`: **1/1 file (`6/6` tests) PASS (`470ms`, `8.87s`)**
- `node tools/check/src/cli.ts`: **PASS**
