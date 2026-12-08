# 2026-12-08 — Perf #736 (`render/resolve` Apple Metal 3 GPU optimization)

**Tool / model:** `[antigravity gemini-4-neon]` (swarm worker `@water-border`)  
**Issue:** Refs #736 (`gpu.resolve` / `packages/render/src/resolve/**` slice)  
**Branch:** `antigravity/perf-736-render-resolve`

## What changed

Strictly scoped to `packages/render/src/resolve/{resolve.wgsl,pass.ts,pass.test.ts}` plus this log:

1. **5-tap full-3×3-footprint colour neighbourhood (`resolve.wgsl`):** Replaced the 9-tap `textureLoad(sceneColor)` 3×3 loop + 9 `toWork()` divisions with 1 exact centre load `c0` + 4 bilinear 2×2 corner taps (`t0`, `(t1.x, t0.y)`, `(t0.x, t1.y)`, `t1`) covering all 9 texels (including diagonals) in 5 loads and 5 `toWork()` divisions (-44%), folded sequentially into `m1`/`m2` with pure Salvi variance clipping (`sigma * 2.0`, eliminating `lo`/`hi` live registers).
2. **2×2 hardware `textureGather(sceneDepth)` dilation (`resolve.wgsl`, `pass.ts`):** Replaced 5 `textureLoad(sceneDepth)` instructions with 1 hardware `textureGather(sceneDepth, depthSampler, ...)` via a dedicated non-filtering nearest clamp sampler at `@binding(7)` (-80% depth texture instructions).
3. **Baked 3-row vertex-shader depth reprojection & hoisted frame constants (`resolve.wgsl`, `pass.ts`):** Added `inSize: vec4<f32>` (`inW, inH, 1/inW, 1/inH`, raising `PARAM_FLOATS` from 12 to 16 with finite guards and `GPUShaderStage.VERTEX` visibility on `@binding(1)`), folded `nearTexel -> jittered NDC` (cancelling `frame.jitter` analytically) and `prevClip -> prevUV` into 3 `@interpolate(flat)` vertex rows (`reprojU`, `reprojV`, `reprojW` — 3 `dot()`s + 1 divide vs full `mat4` multiply), hoisted `expNow, invExp, wStore, invWStore, jitterPx, outOverIn, invHistoryMoving, expNow * INV_TONE_KNEE` into `vs`, and fused `expNow * INV_TONE_KNEE` into `toWork()`.
4. **Contrast-adaptive history & `soft` fast-path + conditional `motionTex` (`resolve.wgsl`):** Gated `textureLoad(motionTex, ...)` behind `params.mode.y < 0.5`; gated the 4 outer Catmull-Rom `historyTex` fetches (`sampleHistory`) and the `soft` `sceneColor` bilinear fallback behind local 3×3 contrast `isEdge = max(sigma) > 0.25 * max(mean.x, 0.05)` (and skipped Catmull-Rom outer lobes when `f * (1 - f)` sum `< 0.025`), so smooth sky/fog/terrain/water regions use 1 bilinear `historyTex` fetch (-80%) and 0 `soft` fetches while sharp edges keep full 5-tap Catmull-Rom.
5. **Lifecycle OOM rollback (`pass.ts`, `pass.test.ts`):** Wrapped post-await GPU resource creation in `ResolvePass.init()` inside `try { ... } catch (err) { this.destroy(); throw err; }` and added unit tests covering `params[12..15]` finite fallback and partial-init OOM cleanup.

## Real Apple Metal 3 GPU measurements

Measured via `node tools/bench/gpu-checks/render-taa.ts --no-shots --seconds=3` on macOS arm64 (`Chrome 159.0.8154.6`, `apple · metal-3`, `0` errors):

| Scenario | Baseline p50 / p95 / max (ms) | Optimized p50 / p95 / max (ms) | Delta p50 / p95 |
| --- | ---: | ---: | ---: |
| `laptop 1920×1080 (60%, 1152×648)` | `2.194 / 3.966 / 4.029` | **`1.380 / 1.615 / 1.658`** | **`-37.1%` / `-59.3%`** |
| `laptop 1920×1080 (75%, 1440×810)` | `2.746 / 4.302 / 4.404` | **`1.377 / 1.757 / 2.247`** | **`-49.9%` / `-59.2%`** |
| `hero 2560×1440 (75%, 1920×1080)` | `2.386 / 4.371 / 4.685` | **`1.846 / 2.682 / 2.816`** | **`-22.6%` / `-38.6%`** |
| `hero 2560×1440 (100%, 2560×1440)` | `2.834 / 3.800 / 3.948` | **`2.028 / 3.168 / 3.236`** | **`-28.4%` / `-16.6%`** |
| `ref-first-light` walk (`laptop`, `?flags=taa,render-hifi`) | `2.070 / 2.529` | **`1.100 / 2.086`** | **`-46.9%` / `-17.5%`** |

Note: Standalone `render-taa.ts` runs a lightweight test scene (~2 ms/frame total) where Apple Silicon GPU DVFS clocks down relative to full-stack workloads; even with that floor, `gpu.resolve` dropped by 22.6%–49.9% p50 and 16.6%–59.3% p95 across every tested tier.

## Quality & verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `biome check packages/render/src/resolve` & `tsc --noEmit -p packages/render/tsconfig.json`: PASS (`0` issues)
- `@arcward/render` Node tests (`src/resolve/`): **4/4** files, **47/47** tests PASS
- `@arcward/render` Chromium WebGPU tests (`src/resolve/pass.browser.test.ts` + `src/resolve/rebase.browser.test.ts`): **2/2** files, **15/15** tests PASS:
  - Still camera error vs supersampled ref: `0.0146` (`scale 1`), `0.0201` (`0.75`), `0.0267` (`0.6`); flicker `0.00288` / `0.00305` / `0.00238` (limit `< 0.004`)
  - Moving camera: `scale 1` change `1.00x` / error `0.0284` (vs plain `1.24x` / `0.0477`); `scale 0.6` change `0.91x` / error `0.0379` (vs plain `1.19x` / `0.0489`)
  - Moving ball motion vectors: `0.0139` vs `0.0158` without vectors
  - Extreme HDR star disc (`60%`, 40 frames): brightest `1222.0`, `16` pixels over `50` (`< 2%`)
  - Floating-origin `REBASE_M` + `ts = 0` seam continuity (`<= 0.01 px`): 2/2 PASS
