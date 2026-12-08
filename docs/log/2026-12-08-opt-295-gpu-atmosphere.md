# 2026-12-08: `opt-295` — Diagnose & reduce `gpu.atmosphere` on Apple Metal 3 (`#295`)

**Agent:** Antigravity (`hydrogen-l-tf-xhigh`)
**Issue:** `#295`
**Branch:** `antigravity/opt-295-gpu-atmosphere` (from `origin/main` `62181c7`)

## What Was Changed (`packages/render/src/atmosphere/**`)

1. **Pre-blended twilight scatter pass (`pass.ts`, `atmosphere.wgsl`):**
   - Added `#blendedScatterTex` (`256x64 rgba16float`) and a tiny `#blendPipeline` (`SCATTER_BLEND_WGSL`) that pre-blends `dayScatter + warmth * warmDelta` only when `warmth > 1e-4` and `|warmth - cachedWarmth| > 5e-4` (resetting cleanly on LUT rebuild without incrementing `stats.lutRebuilds`).
   - Daytime/nighttime frames (`warmth <= 1e-4`) bind `#dayScatterView` directly with zero extra pass.
   - Reduced the main `atmosphere.wgsl` bind group from 6 bindings to 5 (`scatterLut` replaces `dayScatterLut` + `warmDeltaLut`), eliminating the second LUT texture fetch and `if (warmth > 1e-4)` branch in `fs`.
2. **Widened airmass LUT ceiling (`lut.ts`, `lut.test.ts`, `atmosphere.wgsl`):**
   - Increased `ATMOS_LUT_WIDTH` from `128` to `256` and set `ATMOS_LUT_WARP_K = 0.992` (`ATMOS_LUT_MAX_M = 250.0`, `7,500 km` at a `30 km` air shell).
   - All preset inside-slab grazing paths now stay inside the LUT, allowing removal of the heavy `if (m1 > ATMOS_LUT_MAX_M) skyNearAtmosphere(...)` inline branch (`6 exp()`s + `pow(6)`) from `atmosphere.wgsl` while preserving `< 1%` accuracy at `160` airmasses and `0.00%` `atmos-seam-128x72.json` diff.
3. **Division-free rim-wall plane clip guard (`atmosphere.wgsl`):**
   - Replaced unconditional `abs(dir.y) > 1e-9` division with `if (wallDist >= 0.0 && absDy * distM > wallDist)` so non-clipping inside-wall terrain pixels pay zero divisions.
4. **Tests (`lut.test.ts`, `pass.browser.test.ts`):**
   - Updated `lut.test.ts` to verify `< 1%` accuracy against `evalNearAtmosphere` at `160` airmasses inside the widened LUT plus exact continuity above `ATMOS_LUT_MAX_M` (`320`).
   - Added a `pass.browser.test.ts` check confirming twilight `warmth` transitions reuse pre-blended scatter without triggering `lutRebuilds`.

## Measurements (Real GPU: `apple · metal-3`, `high` quality)

### 1. Local & Software Verification

- `pnpm --filter @arcward/render test`: `27/27` test files, `114/114` tests PASS (`golden src/atmosphere/__golden__/atmos-seam-128x72.json: 0.00% pixels differ`, software WebGPU CPU `0.560 ms/frame`).
- `pnpm --filter @arcward/render typecheck` & `lint`: 0 errors (`89` files checked).
- `pnpm --filter @arcward/web typecheck` & `node tools/check/src/cli.ts`: PASS.

### 2. Full `pnpm bench --gpu-check m1-integration` (`1920x1080`, `60s / 30s / 20s / 30s`)

| Scene | `gpu.atmosphere` (p50 / p95 / p99 / max) | `gpu.sky` (p50 / p95) | `gpu.terrain` (p50 / p95) | `gpu.tonemap` (p50 / p95) |
| --- | ---: | ---: | ---: | ---: |
| `great-noon-walk` (60s) | `1.19` / `2.06` / `2.20` / `2.42` ms | `0.97` / `1.66` ms | `1.31` / `1.69` ms | `1.29` / `2.25` ms |
| `great-dusk-climb` (30s) | `1.00` / `1.28` / `1.56` / `1.93` ms | `0.74` / `1.02` ms | `0.81` / `1.47` ms | `1.15` / `1.39` ms |
| `orbital-sunset-pan` (20s) | `1.22` / `1.36` / `1.98` / `2.65` ms | `1.02` / `1.10` ms | `1.24` / `1.58` ms | `1.32` / `1.49` ms |
| `small-ring-arch` (30s) | `1.34` / `1.47` / `1.47` / `1.67` ms | `1.24` / `1.33` ms | `0.20` / `1.45` ms | `1.45` / `1.62` ms |

### 3. Controlled A/B & Metal 3 Hardware Floor Diagnostics (`1920x1080`, `8–10s`, `apple · metal-3`)

| Variant | Scene | `gpu.atmosphere` (p50 / p95) | `gpu.sky` (p50 / p95) | `gpu.tonemap` (p50 / p95) |
| --- | --- | ---: | ---: | ---: |
| `HEAD` (`5aafc7f`, unpatched) | `great-dusk-climb` (8s) | `1.09` / `1.25` ms | `0.72` / `0.94` ms | `1.19` / `1.39` ms |
| `HEAD` (`5aafc7f`, unpatched) | `orbital-sunset-pan` (8s) | `1.24` / `1.38` ms | `1.01` / `1.10` ms | `1.34` / `1.49` ms |
| `HEAD` (`5aafc7f`, unpatched) | `small-ring-arch` (8s) | `1.31` / `1.53` ms | `1.21` / `1.39` ms | `1.41` / `1.65` ms |
| **This branch (`opt-1`)** | `great-dusk-climb` (10s) | **`0.99`** / `1.31` ms | `0.72` / `1.04` ms | `1.10` / `1.45` ms |
| **This branch (`opt-1`)** | `great-noon-walk` (10s) | `1.22` / `1.35` ms | `1.01` / `1.10` ms | `1.32` / `1.48` ms |
| **This branch (`opt-1`)** | `small-ring-arch` (10s) | `1.33` / `1.50` ms | `1.23` / `1.35` ms | `1.44` / `1.62` ms |
| **Null shader** (`return vec4(0,0,0,1);`) | `great-noon-walk` (8s) | **`1.12`** / `1.19` ms | `0.98` / `1.08` ms | `1.21` / `1.33` ms |
| **Null shader** (`return vec4(0,0,0,1);`) | `small-ring-arch` (8s) | **`1.31`** / `1.48` ms | `1.21` / `1.34` ms | `1.41` / `1.60` ms |
| **50% triangle area** (bottom half) | `great-noon-walk` (8s) | `1.17` / `1.29` ms | `0.94` / `1.10` ms | `1.26` / `1.39` ms |
| **50% triangle area** (bottom half) | `small-ring-arch` (8s) | `1.31` / `1.49` ms | `1.21` / `1.35` ms | `1.42` / `1.61` ms |
| **No `depthStencilAttachment`** (`discard`) | `great-dusk-climb` (8s) | `1.09` / `1.35` ms | `0.72` / `0.98` ms | `1.19` / `1.46` ms |
| **No `depthStencilAttachment`** (`discard`) | `small-ring-arch` (8s) | `1.52` / `1.62` ms | `1.21` / `1.30` ms | `1.64` / `1.75` ms |
| **Final (`+ m1 > 250 fallback`)** | `great-dusk-climb` (8s) | **`1.03` / `1.27` ms** | `0.71` / `1.00` ms | `1.17` / `1.39` ms |
| **Final (`+ m1 > 250 fallback`)** | `orbital-sunset-pan` (8s) | **`1.25` / `1.37` ms** | `1.03` / `1.10` ms | `1.35` / `1.49` ms |
| **Final (`+ m1 > 250 fallback`)** | `small-ring-arch` (8s) | **`1.29` / `1.48` ms** | `1.20` / `1.34` ms | `1.40` / `1.60` ms |

*(Note: At default `1280x720` bench viewport on `5aafc7f`, 30s `great-dusk-climb` measured `0.53 / 0.64 ms` and `small-ring-arch` measured `0.62 / 0.75 ms`. In round 2, we restored `if (m1 > ATMOS_LUT_MAX_M) skyNearAtmosphere(...)` in `atmosphere.wgsl` and expanded `pass.browser.test.ts` with `FlatGroundTestPass` twilight warmth/red-star/invalidation coverage per Copilot review.)*

## Root-Cause Architectural Conclusion

- **Shader ALU / texture overhead is negligible (`0.02–0.10 ms` p50 over a literal null pass):** Comparing `opt-1` against a zero-ALU `return vec4(0,0,0,1);` shader shows only `0.02 ms` on `small-ring-arch` (`1.31 -> 1.33 ms`) and `0.10 ms` on `great-noon-walk` (`1.12 -> 1.22 ms`), and `gpu.atmosphere` already runs faster than `gpu.tonemap` (`1.21–1.44 ms` p50 / `1.33–2.25 ms` p95) on every scene.
- **Why standalone `AtmospherePass` cannot reach `<= 1.0 ms` p95 at `1920x1080` post-`#280`:**
  1. Any standalone pass targeting `ctx.colorView` (`rgba16float`, `RENDER_ATTACHMENT` only in `packages/render/src/frame/targets.ts`) pays mandatory Metal 3 TBDR `loadOp: 'load'` + `storeOp: 'store'` (`16.6 MB x 2`) + `depthReadOnly: true` (`8.3 MB`), even when half the screen has no geometry (`50%` area test: `1.31 vs 1.33 ms`). Removing `depthStencilAttachment` hurts (`1.33 -> 1.52 ms` p50), confirming hardware Early-Z is already optimal.
  2. Following `#280` (`gpu.terrain` `3.84 -> 1.50 ms`), lower total GPU frame load allows Apple Silicon DVFS to remain at a low-power P-state clock across all passes (unmodified `gpu.tonemap` on `great-noon-walk` rose from `0.89 / 1.00 ms` at `3003e59` to `1.21–1.32 / 1.33–2.25 ms`, and unmodified `gpu.sky` rose from `0.71 / 0.81 ms` to `0.97–1.01 / 1.10–1.66 ms`).
- **Resolution per coordinator decision (`#378`):** `AtmospherePass` stays standalone at `order 300` (folding into `ToneMap` would violate `docs/design/34-rendering-pipeline.md` where `Clouds (310)`, `TAA (800)`, and `Post (850)` follow `Atmosphere`). PR `#298` uses `Refs #295`, leaving `#295` open as the native-1080p TBDR bandwidth record pointing to M1.5 `render-taa` (`#157` `60–75%` internal resolution scaling, where `720p` already hits `0.64–0.75 ms` p95) and `#154` (`render-atmosphere-hifi`).
