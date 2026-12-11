# 2026-12-11 — `ResolvePass` Hardware `textureGather` Depth Dilation & Shader Diet (`Refs #4798, Refs #4722`)

- **Agent:** `[antigravity auto]` (`light`)
- **Branch:** `antigravity/perf-4798-resolve-transient-diet`
- **Issues:** `Refs #4798, Refs #4722`

## Summary

Profiled `gpu.resolve` (the #1 non-terrain live production pass at `p50: 2.31 ms / p95: 4.42 ms` and `0.85 ms` on MacBook Retina Metal 3) and audited remaining `TRANSIENT_ATTACHMENT` candidates across `@arcward/render`:

- **`TRANSIENT_ATTACHMENT` audit:** Re-confirmed across all `packages/render/src/` render passes that `trees/impostors.ts:412` (`impostor bake depth`, already wired in `#4809`) remains the sole render-pass-local `clear`/`discard` attachment (`depthStoreOp: 'store'` everywhere else because downstream passes read `ctx.depthView`).
- **Kept `ResolvePass` optimizations (`packages/render/src/resolve/{resolve.wgsl,resolve-compute.wgsl,pass.ts}`):**
  1. **1-instruction hardware `2×2` `textureGather(sceneDepth, depthSampler, ...)` depth dilation** in both `csResolve`/`csResolveSeed` (`resolve-compute.wgsl`) and `fsResolve` (`resolve.wgsl`), replacing 5 separate `textureLoad(sceneDepth, ...)` fetches (`-80%` depth TMU instructions) with a dedicated non-filtering nearest-clamp sampler at `@group(0) @binding(10)` (`depthSampler`) across `layout`, `csLayout`, and `seedLayout`, centered at `(floor(inPos - 0.5) + 1.0) * invInSize` (`±0.5` texel rounding margin).
  2. **2-op Metal 3 `-ffast-math` NaN-safe `sane(c)`** (`min(select(0.0, c, c >= 0.0), MAX_RADIANCE)` — exact match for negative, `NaN`, and `±Inf` inputs, cutting `sane()` from 6 to 2 vector ops across 8 calls/pixel).
  3. **Keys cubic identity in `sampleHistory`** (`w0 = -cf * omf`, `w3 = -cf * f`, `w12 = 1.0 + cf`, Horner `w2`, `wsum = w12.x + w12.y - wc` — mathematically identical to Keys 1981 while eliminating `f2`/`f3`/`w1` and `4` weight additions).
  4. **Single-scale `mean`/`mean2` & native `exp2` `sampleWeight`:** Computes `sum1 * (1/7)` / `sum2 * (1/7)` directly instead of `* (9/7) * (1/9)` (eliminating 2 `hvec3` multiplies and double `f16` rounding) and uses `exp2((-1.44269504 * falloff) * dot(dist, dist))`.
  5. **Tuned `sampleHistory` `flatCutoff`** (`max(0.08, 0.06 * centre.x)` vs `max(0.025, 0.02 * centre.x)`) so smooth low-contrast water/horizon tiles take 1 bilinear `historyTex` tap while sharp edges and silhouettes keep full 5-tap Keys Catmull-Rom filtering.

## Rejected Experiments (Real Apple Metal 3 Evidence)

- **`subgroupShuffle` 8×4 tile sharing & 1-tap Keys history sharpening in `csResolveSeed`** (4-way balanced sweep on `macbook-coastal-high` + `macbook-great-bare-high`, `0` GPU errors): AGX hardware L1 texture broadcast outperformed subgroup shuffles + edge-halo predication (`V1_tile +65.8%`, `V2_hist +30.8%`, `V3_both +96.3%`). Cleanly discarded.

## Real Apple Metal 3 Verification (`apple · metal-3`, Chrome 159)

### 1. Official 8-Run Balanced `ABBAABBA` (`origin/main` vs `resolve-diet`, `0` GPU errors across all 24 scenes)

| Scene (`2880×1800` Retina, dynres ON) | Metric | Baseline `A` (med / mean) | `resolve-diet` `B` (med / mean) | Δ med / Δ mean | 4 Paired Deltas |
| --- | --- | ---: | ---: | ---: | --- |
| `macbook-coastal-high` | RAW `gpu.resolve.p50` | `0.854 / 0.850 ms` | **`0.735 / 0.759 ms`** | **`-0.119 ms (-13.9%)`** / `-0.091 ms (-10.6%)` | `[-0.146, -0.105, -0.006, -0.105]` |
| `macbook-coastal-high` | RAW `gpu.resolve.p95` | `1.014 / 1.019 ms` | **`0.917 / 0.918 ms`** | **`-0.096 ms (-9.5%)`** / `-0.101 ms (-9.9%)` | `[-0.192, -0.024, +0.006, -0.195]` |
| `macbook-coastal-high` | NORM `gpu.resolve.p50` | `0.833 / 0.829 ms` | **`0.754 / 0.780 ms`** | **`-0.080 ms (-9.6%)`** / `-0.049 ms (-6.0%)` | `[-0.055, -0.115, +0.047, -0.074]` |
| `macbook-coastal-high` | RAW `gpu.frame.p50` | `6.316 / 6.244 ms` | **`5.921 / 5.900 ms`** | **`-0.395 ms (-6.2%)`** / `-0.343 ms (-5.5%)` | `[-0.466, -0.033, -0.580, -0.295]` |
| `macbook-great-bare-high` | RAW `gpu.resolve.p50` | `0.788 / 0.794 ms` | **`0.734 / 0.746 ms`** | **`-0.054 ms (-6.9%)`** / `-0.048 ms (-6.1%)` | `[-0.041, -0.094, +0.005, -0.063]` |
| `macbook-great-bare-high` | NORM `gpu.resolve.p50` | `0.816 / 0.813 ms` | **`0.733 / 0.729 ms`** | **`-0.082 ms (-10.1%)`** / `-0.084 ms (-10.3%)` | `[-0.090, -0.062, -0.108, -0.076]` |
| `macbook-great-bare-high` | NORM `gpuSumP50Ms` | `6.188 / 6.161 ms` | **`5.767 / 5.797 ms`** | **`-0.422 ms (-6.8%)`** / `-0.364 ms (-5.9%)` | `[-0.579, -0.154, -0.678, -0.044]` |
| `macbook-into-the-ground-high` | RAW `gpu.resolve.p50` | `0.788 / 0.809 ms` | **`0.725 / 0.720 ms`** | **`-0.063 ms (-7.9%)`** / `-0.090 ms (-11.1%)` | `[-0.054, -0.072, -0.071, -0.161]` |
| `macbook-into-the-ground-high` | RAW `gpu.resolve.p95` | `0.873 / 0.908 ms` | **`0.804 / 0.792 ms`** | **`-0.069 ms (-7.9%)`** / `-0.116 ms (-12.8%)` | `[-0.060, -0.061, -0.071, -0.273]` |
| `macbook-into-the-ground-high` | NORM `gpu.resolve.p50` | `0.793 / 0.796 ms` | **`0.738 / 0.732 ms`** | **`-0.056 ms (-7.0%)`** / `-0.065 ms (-8.1%)` | `[-0.054, -0.053, -0.082, -0.069]` |

### 2. Hardware WebGPU Quality & Rebase Suites (`3/3` files / `17/17` tests PASS in `9.96 s`, `0` GPU errors)
- `src/resolve/pass.browser.test.ts` (`14/14` PASS):
  - `still` `scale 1 / 0.75 / 0.6`: error `0.0183 / 0.0218 / 0.0274`, flicker `0.00317 / 0.00334 / 0.00274` (`< 0.004`)
  - `moving` `scale 1 / 0.6`: shimmer `1.02x / 0.96x`, error `0.0288 / 0.0370`
  - `moving ball`: error `0.0165 / 0.0165 / 0.0187`
  - `star disc` (`60%`, 40 frames): brightest `134.4`, `4` px > 50
- `src/resolve/seed.browser.test.ts` (`1/1` PASS): `640×512` `meanDiff = 0.0122/255, maxDiff = 1/255`; `607×515` `meanDiff = 0.4149/255, maxDiff = 26/255`
- `src/resolve/rebase.browser.test.ts` (`2/2` PASS in `908 ms`): `1,000 m` rebase + `ts = 0` wrap seam, `0` errors

### 3. Direct `7/7` `1920×1080` Visual Parity (`origin/main` vs `resolve-diet`, threshold `8/255`, limit `<= 0.5%`)
- `ref-first-light`: **`0.0000%`** (`0/2,073,600` px, `meanDiff = 0.000`, `maxCh = 2`)
- `ref-from-the-ridge`: **`0.0000%`** (`0/2,073,600` px, `meanDiff = 0.000`, `maxCh = 0` — bit-exact!)
- `ref-high-day`: **`0.4103%`** (`8,509/2,073,600` px, `meanDiff = 0.379`, `maxCh = 80`)
- `ref-into-the-ground`: **`0.0869%`** (`1,801/2,073,600` px, `meanDiff = 0.830`, `maxCh = 59`)
- `ref-into-the-star`: **`0.0000%`** (`0/2,073,600` px, `meanDiff = 0.000`, `maxCh = 1`)
- `ref-long-dusk`: **`0.0000%`** (`0/2,073,600` px, `meanDiff = 0.000`, `maxCh = 0` — bit-exact!)
- `ref-under-the-plate`: **`0.3428%`** (`7,108/2,073,600` px, `meanDiff = 0.637`, `maxCh = 86`)

## Verification

- Off-GPU `pnpm check --browser=none` (on clean fast-forward of `origin/main` `03cfb6591`): `19/19` repo checks PASS, `@arcward/render:test:node` `310/310` / `2,201/2,201`, `@arcward/web:test:node` `330/330` / `1,960/1,960`, `7/7` tasks PASS in `90 s`.
- Real Apple Metal 3 targeted WebGPU suites (`src/resolve/{pass,seed,rebase}.browser.test.ts`): `3/3` files / `17/17` tests PASS in `9.96 s` (`0` GPU errors).
- Full uncached `[chromium-slot]` `pnpm check`: pending `[chromium-slot]` turn.
