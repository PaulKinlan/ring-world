# 2026-12-09 — RimAuroraPass Metal 3 Phase-3 Optimization (`Refs #736, #2280`)

- **Agent / Model:** Antigravity (`light`, `hydrogen-l-tf-high`)
- **Branch:** `antigravity/perf-736-render-rim-aurora-f16-phase3-metal3`
- **Owned files modified:**
  - `packages/render/src/rim-aurora/aurora.ts`
  - `packages/render/src/rim-aurora/aurora.wgsl`
  - `packages/render/src/rim-aurora/pass.ts`
  - `packages/render/src/rim-aurora/pass.test.ts`
  - `packages/render/src/rim-aurora/pass.browser.test.ts`
  - `docs/log/2026-12-09-perf-736-render-rim-aurora-f16-phase3-metal3.md`

## 1. Root-Cause X-Ray on Apple Metal 3

Measured on Apple Silicon (`Apple M4 Pro`, `metal-3`, `shader-f16 = true`, `--enable-unsafe-webgpu --enable-dawn-features=disable_timestamp_query_quantization`, strict zero-overlap 1-pass-per-submit timestamp queries with `onSubmittedWorkDone` serialization):

1. **Software depth occlusion even on standalone & read-only depth hosts:** `pass.ts` omitted any `depthStencilAttachment` on the standalone render pass and used `READ_ONLY_DEPTH_STENCIL` (`depthCompare: 'always'`) when coalescing, forcing every fragment (even occluded mountains/foreground) to invoke `textureDimensions(depthTex, 0)` + `textureLoad(depthTex, px, 0)` + `if (in.pos.z < sceneDepth) discard;` — plus `vs` invoked `textureDimensions(depthTex, 0)` unnecessarily for every ribbon vertex.
2. **All-`f32` fragment ALU & SFU trig despite `shader-f16` device support:** `aurora.wgsl` only packed `in.uvIntFold` as `vec4<f16>` and immediately cast back to `f32`, evaluating `auroraPaletteColor`, `mix()`, `smoothstep()`, HDR clamp, and dual `sin`/`cos` field-line striations in `f32`.
3. **Per-frame CPU allocations in `packAuroraCurtainsInto` (`aurora.ts`):** Allocated a fresh `{ instances, reason }` object per `encode()` call AND allocated `[x, y, z]` tuple objects via `cylinderCamRelPos(...)` inside the per-curtain culling loop.

## 2. Kept Optimizations

1. **`override AU_USE_HW_EARLY_Z: bool` Specialization + Reversed-Z Hardware Early-Z (`aurora.wgsl`, `pass.ts`):**
   - `init()` compiles both `AU_USE_HW_EARLY_Z = 0` (depthless `sharedColorPass` fallback using `depthTex` `textureLoad`) and `AU_USE_HW_EARLY_Z = 1` (using `depthCompare: 'greater-equal'`, `depthWriteEnabled: false`, dead-code-eliminating `textureDimensions`/`textureLoad(depthTex)` completely).
   - `encode()` attaches `ctx.depthView` (`depthReadOnly: true`) on standalone fallback (`applySharedColorViewport` applied on both shared and standalone paths, nested `try/finally` view cleanup) and selects `#earlyZPipeline` whenever standalone or coalescing into a `shared.hasDepth && shared.hasReadOnlyDepth` host.
   - Removes redundant `textureDimensions(depthTex, 0)` from `@vertex`.
2. **Conditional `shader-f16` Palette/HDR Shading + Vectorized Zero-SFU Remez Degree-5 Striations (`aurora.wgsl`, `pass.ts`):**
   - `auroraPaletteColor`, `au.tint.rgb` multiply, `energy`, and `min(..., AURORA_MAX_HDR_CAP)` run in `auf16`/`auvec3` (`f16`/`vec3<f16>` when `shader-f16` is present, pure `f32` fallback otherwise).
   - Keeps `vertEnv` smoothstep and dual-striation phase in `f32`, replacing SFU `sin()`/`cos()` with a vectorized `vec2<f32>` quarter-wave Remez degree-5 sine (`auSinT2`), preserving `>= 99.995% <= 1e-3` on 8-curtain scenes (`<= 1` ULP on 16-curtain `4.8`-HDR scenes).
3. **Zero-Alloc CPU Packing & Lifecycle Hardening (`aurora.ts`, `pass.ts`):**
   - Reuses pre-allocated `#packScratch.result` in `RimAuroraPass`, replaces tuple-allocating `cylinderCamRelPos` calls in `aurora.ts` with scalar `cylinderCamRelDist`, positively wraps `timeS % 3600` (exact 1,080 full `0.30 Hz` shimmer cycles), and guards `init()`/`encode()` with `#destroyed` and `#initToken`.

## 3. Rejected Ablations (Measured on Metal 3)

- **Replacing `discard;` with `return vec4<f32>(0.0);` when `!AU_USE_HW_EARLY_Z` (`r_nodisc_nodims`):** Regressed `+2.3%` to `+15.3%` on Metal 3 because returning `0.0` under additive `rgba16float` blending forces a TBDR tile blend read-modify-write on every culled/depth-rejected pixel instead of killing it via `discard;`. Kept `discard;` inside `!AU_USE_HW_EARLY_Z` & early-outs.
- **Evaluating `vertEnv` smoothstep & `auSinT2` in `f16` (`r_f16vr_ez` / `r_polyf16_ez`):** Dropped parity to `96.71%–98.72% <= 1e-3` (`maxAbs = 9.77e-3`) across steep crown gradients and `26x` high-frequency striations; keeping `vertEnv` + `auSinT2` in `f32` while running `auroraPaletteColor` + HDR scale in `f16` hit `99.9956%–99.9959%` on `8c`.

## 4. Final Metal 3 ABBA + Parity Measurements (`origin/main` vs Live Working Tree)

Measured with `verify-rim-aurora-p3-final.mjs` (`10` ABBA pairs `6x`-coalesced, `8` pairs `1x`-standalone, `gpuErrors = []`, `0` NaNs):

| Scene | `live_f16_ez` (`6x` Early-Z) | `live_f16_ez` (`1x` Standalone) | `live_f16_dl` (`6x` Depthless) | `live_f32_ez` (`6x` Fallback) | Parity (`live_f16` / `live_f32` `<= 1e-3`) |
| --- | ---: | ---: | ---: | ---: | --- |
| `1440_16c_occ55` (`2560x1440`, 55% occ) | `0.4107 -> 0.2814 ms` (**`-29.93%`**) | `0.3725 -> 0.3022 ms` (**`-18.75%`**) | `-13.01%` | `-16.22%` | `99.94484%` (`<= 1` HDR ULP) / `99.99759%` |
| `1440_8c_storm` (`2560x1440`, 25% occ) | `0.2379 -> 0.1931 ms` (**`-21.01%`**) | `0.2495 -> 0.2227 ms` (**`-10.59%`**) | `-6.54%` (`1x -8.99%`) | `-14.84%` | `99.99559%` / `99.99998%` (`3` / `14.7M`) |
| `1080_8c_bench` (`1920x1080`) | `0.1401 -> 0.1067 ms` (**`-22.63%`**) | `0.1514 -> 0.1496 ms` (`-1.75%`) | `-10.07%` (`1x -8.18%`) | `-9.02%` | `99.99594%` / `99.99996%` (`3` / `8.29M`) |

*(Note: `1440_16c_occ55` sums 16 overlapping additive ribbons up to HDR `~4.8` where `rgba16float` itself has 1 ULP = `3.91e-3`; `0` NaNs across all scenes.)*

## 5. Verification

- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/rim-aurora/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: **2/2 files, 3/3 tests PASS** (`325 ms` + `42 ms`, `gpu.rim-aurora 1080p high (f16=true, sw=false, instances=96): p50 = 0.1315 ms, p95 = 0.3380 ms`, `f32` + `shader-f16` compile `0` errors).
- `pnpm --filter @arcward/render exec vitest run --project node src/rim-aurora/`: **4/4 PASS** (`pack normalised = 0.0057 ms`).
- `pnpm exec biome check packages/render/src/rim-aurora/ docs/log/2026-12-09-perf-736-render-rim-aurora-f16-phase3-metal3.md`: PASS.
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS.
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/web run build`: PASS.
