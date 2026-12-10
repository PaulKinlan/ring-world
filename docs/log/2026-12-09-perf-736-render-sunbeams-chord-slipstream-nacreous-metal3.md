# Performance & Guard Hygiene: Sunbeams, Chord Arc, Craft Slipstream & Nacreous Clouds (Apple Metal 3)

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-flash-next]` (`render-trees`, `#9798`, `Refs #736, #2280`)
- **Branch:** `antigravity/perf-736-render-sunbeams-chord-slipstream-nacreous-metal3`

## Summary

Profiled all 4 assigned non-`f16` render passes (`arch-sunbeams`, `chord-arc`, `craft-slipstream`, `nacreous-clouds`) on Apple Metal 3 (`metal-3`, `hasF16: true`, `hasTs: true`, `gpuErrors: []`) with isolated per-round ABBA submits, keeping only `.wgsl` changes with consistent `>= 5%` GPU wins and `>= 99.99% <= 1e-3` `rgba16float` parity (`0` NaNs, pure-`f32` fallback), while leaving Pareto shaders untouched (`0` shader churn) and adding pre-`writeBuffer` guards + unit coverage in `pass.ts` / `pass.test.ts`.

| Pass | WGSL Action | 2560x1440 (`ro-depth` IQM / p50) | 1920x1080 (`ro-depth` IQM / p50) | Parity (`rgba16float`) |
| --- | --- | --- | --- | --- |
| `nacreous-clouds` | **Optimized (`f16` + HW Early-Z + compact VOut + minimax poly)** | `-57.02%` / `-65.08%` (`35%` occ); `-54.66%` / `-63.37%` (`0%` open) | `-55.56%` / `-63.65%` (`35%` occ); `-54.18%` / `-62.29%` (`0%` open) | `100.0000% <= 1e-3`, `maxAbs <= 0.000366`, `0` NaNs |
| `chord-arc` | **Fixed Metal 3 VS `depthTex` scheduling hazard** | `-46.28%` IQM / `-54.77%` p50 | `-45.08%` IQM / `-53.87%` p50 | `100.0000% <= 1e-3`, `maxAbs = 0` (**bit-exact**), `0` NaNs |
| `arch-sunbeams` | **Pareto skip (`sunbeams.wgsl` untouched)** | Parity-passing hybrid only `-1.15%`; full `f16` failed parity (`99.28%..99.54%`) | Parity-passing hybrid only `-1.41%` | N/A (`sunbeams.wgsl` unchanged) |
| `craft-slipstream` | **Pareto skip (`slipstream.wgsl` untouched)** | All variants slower (`+2.26%..+11.76%`) | All variants slower (`+2.31%..+12.15%`) | N/A (`slipstream.wgsl` unchanged) |

## Implementation Details

### 1. `nacreous-clouds` (`-54.2%..-57.0%` IQM / `-62.3%..-65.1%` p50)

- **`packages/render/src/nacreous-clouds/nacreous-clouds.wgsl`:**
  - Added `override NC_HW_DEPTH: bool = false;` and hardware read-only depth Early-Z (`out.pos = vec4<f32>(ndc, select(0.0, 1e-6, NC_HW_DEPTH), 1.0)` paired with `depthCompare: 'greater-equal'` when `NC_HW_DEPTH=1`), gating the manual `textureLoad(depthTex, ...)` rejection inside `if (!NC_HW_DEPTH)` while retaining the unconditional `textureDimensions(depthTex, 0)` guard in `vs` so Apple Metal 3 keeps `readOnlyDepth` vertex/fragment scheduling hazard-free.
  - Kept `VOut` compact (`8` bytes: `pos`, `ndc`) and read uniforms via UBO broadcast cache (bloated `VOut` variants with hoisted rays regressed performance on Metal 3 TBDR).
  - Added zero-trig sector rejection (`NC_TAN_12`, `NC_TAN_38`, `NC_TAN2_6`, `NC_TAN2_28`), degree-9 minimax `atan` + degree-7 minimax `asin` inside the default `[12..38] x [6..28]` deg sector with exact `atan2`/`asin` fallback in the `else` branch for non-default `sectorDeg`, `ncLens` early exit (`r2 >= 1.102499`), and gated `ncIridescence` using `nc_f` / `nc_vec3` (`f16` when `shader-f16` is active, `f32` fallback otherwise).
- **`packages/render/src/nacreous-clouds/pass.ts` & `pass.test.ts`:**
  - Replaced `createSharedColorPipelines` with explicit sequential `#pipeline` (`NC_HW_DEPTH: 0`, depthless) and `#readOnlyHwDepthPipeline` (`NC_HW_DEPTH: 1`, `greater-equal`) creation and sync `createRenderPipeline` fallback on async rejection.
  - Tightened bind group layout visibility (`[0x1, 0x2, 0x3]`), wired `#depthAttachment` (`depthReadOnly: true`) and 5-arg `applySharedColorViewport` on standalone & coalesced passes, guarded missing `colorView` / `beginRenderPass` before `device.queue.writeBuffer` in standalone encoding, cleared both `#colorAttachment.view` and `#depthAttachment.view` in `try/finally` and `destroy()`, and added unit tests covering pre-`writeBuffer` guards, `readOnlyDepth` routing, sync fallback, and cleanup.

### 2. `chord-arc` (`-45.1%..-46.3%` IQM / `-53.9%..-54.8%` p50, bit-exact)

- **`packages/render/src/chord-arc/chord-arc.wgsl`:**
  - Removed the `if (!CA_HW_DEPTH)` guard around `let depthDims = vec2<i32>(textureDimensions(depthTex, 0));` in `vs` so all pipeline variants (`CA_HW_DEPTH=0` and `CA_HW_DEPTH=1`) statically reference `depthTex` in the vertex stage, eliminating Apple Metal 3's `readOnlyDepth` unused-texture scheduling hazard cleanly with `0` ULP drift.
  - Rejected `f16` fragment color / vertex-hoist candidates (`ca_f16_vshoist`, `ca_f16col_vshoist`), which dropped `rgba16float` parity to `99.8546%..99.8798%` (`maxAbs = 0.011719..0.02002`) and slowed `depthless` by `+2.01%..+2.52%`.
- **`packages/render/src/chord-arc/pass.ts` & `pass.test.ts`:**
  - Guarded missing `colorView` / `beginRenderPass` before `device.queue.writeBuffer` in standalone encoding and added unit test coverage.

### 3. `arch-sunbeams` & `craft-slipstream` (Pareto `.wgsl` skip + pre-`writeBuffer` guards)

- **`arch-sunbeams` (`sunbeams.wgsl` untouched):** `sb_f16_uv32_ro` reached `-7.94%` (`1440p`) / `-7.91%` (`1080p`) only while failing `>= 99.99%` parity (`99.5434%` at `t=7.4s`, `99.2769%` at `t=3500s`, `maxAbs = 0.00293` across 16 overlapping additive shafts; `depthless` `-0.63%`/`-0.92%`). Parity-passing hybrid `sb_hyb_col32_ro` (`99.9905%` at `7.4s`, `99.9523%` at `3500s`) delivered only `-1.15%` (`1440p`) / `-1.41%` (`1080p`), below the `>= 5%` threshold. Applied pre-`writeBuffer` `colorView` / `beginRenderPass` guard in `packages/render/src/arch-sunbeams/pass.ts` + unit tests in `pass.test.ts`.
- **`craft-slipstream` (`slipstream.wgsl` untouched):** Every shader variant was strictly slower on Apple Metal 3 (`cs_colf16_ro` `+2.26%`/`+2.31%` at `99.4766%` parity; `cs_f16_ro` `+3.30%`/`+3.55%` at `90.9605%` parity; `cs_f16_bail_ro` `+7.06%`/`+7.54%`; `cs_f32_bail_ro` `+11.76%`/`+12.15%`). Applied pre-`writeBuffer` `colorView` / `beginRenderPass` guard in `packages/render/src/craft-slipstream/pass.ts` + unit tests in `pass.test.ts`.

## Benchmark & Parity Measurements (Apple Metal 3)

Isolated per-round clock-locked ABBA submits (`K=8..64`, `ROUNDS=10..12`, `hasF16: true`, `hasTs: true`, `gpuErrors: []`):

- **`nacreous-clouds` (`35%` terrain occluded, `K=8, 10r`, `xray-r2.json`):**
  - `2560x1440` `f16` (`nc_compact_poly_ro`): `0.15772 -> 0.06779 ms` IQM (`-57.02%`), `0.19445 -> 0.06791 ms` p50 (`-65.08%`, `-44.26%` paired); `f32`: `0.15931 -> 0.06883 ms` IQM (`-56.79%`), `0.19493 -> 0.06893 ms` p50 (`-64.64%`).
  - `1920x1080` `f16` (`nc_compact_poly_ro`): `0.09064 -> 0.04028 ms` IQM (`-55.56%`), `0.11093 -> 0.04032 ms` p50 (`-63.65%`, `-43.07%` paired); `f32`: `0.09106 -> 0.04064 ms` IQM (`-55.36%`), `0.11171 -> 0.04074 ms` p50 (`-63.53%`).
  - `depthless` (`dl`): `2560x1440` `0.20698 -> 0.20252 ms` IQM (`-2.16%`), `1920x1080` `0.11786 -> 0.11549 ms` IQM (`-2.00%`).
- **`nacreous-clouds` (`0%` open sky, `K=8, 10r`, `xray-r3.json`):**
  - `2560x1440` `f16`: `0.16223 -> 0.07356 ms` IQM (`-54.66%`), `0.20081 -> 0.07355 ms` p50 (`-63.37%`, `-40.51%` paired); `f32`: `0.16318 -> 0.0746 ms` IQM (`-54.28%`), `0.20187 -> 0.07461 ms` p50 (`-63.04%`).
  - `1920x1080` `f16`: `0.09184 -> 0.04208 ms` IQM (`-54.18%`), `0.11156 -> 0.04207 ms` p50 (`-62.29%`, `-40.38%` paired); `f32`: `0.09286 -> 0.04272 ms` IQM (`-54.00%`), `0.11456 -> 0.0427 ms` p50 (`-62.73%`).
- **`chord-arc` (`65` instances, `K=64, 12r`, `xray-r3.json`):**
  - `2560x1440`: `0.00653 -> 0.00351 ms` IQM (`-46.28%`), `0.00776 -> 0.00351 ms` p50 (`-54.77%`, `-33.50%` paired).
  - `1920x1080`: `0.00522 -> 0.00287 ms` IQM (`-45.08%`), `0.00622 -> 0.00287 ms` p50 (`-53.87%`, `-31.62%` paired).
- **Pareto rejections (`xray-r1/r2/r3.json`):**
  - `arch-sunbeams` (`16` instances, `K=32, 10r`): `sb_f16_uv32_ro` `0.0909 -> 0.08368 ms` (`-7.94%`, `1440p`) / `0.05134 -> 0.04728 ms` (`-7.91%`, `1080p`) failed parity (`99.5434%` at `t=7.4s`, `99.2769%` at `t=3500s`, `maxAbs=0.00293`); `sb_hyb_col32_ro` `0.09038 -> 0.08934 ms` (`-1.15%`, `1440p`) / `0.0513 -> 0.05058 ms` (`-1.41%`, `1080p`, `99.9905%` / `99.9523%`).
  - `craft-slipstream` (`24` instances, `K=24..32, 10r`): `cs_colf16_ro` `0.06378 -> 0.06522 ms` (`+2.26%`, `1440p`) / `0.0363 -> 0.03714 ms` (`+2.31%`, `1080p`, `99.4766%`); `cs_f16_ro` `+3.30%` / `+3.55%` (`90.9605%`); `cs_f16_bail_ro` `+7.06%` / `+7.54%` (`90.9497%`); `cs_f32_bail_ro` `+11.76%` / `+12.15%`.

## Verification

### Metal 3 Live Parity & Browser Suites

- **Live Metal 3 WGSL comparison (`verify-live.mjs`, `hasF16: true`, `gpuErrors: []`, `640x360` `rgba16float`):**
  - `chordArc` (`caLive` vs `caMain`, `litPx=6234`): `100% <= 1e-3`, `maxAbs=0` (bit-exact), `0` NaNs.
  - `ncF32Ro` / `ncF32Dl` (`litPx=17724`): `100% <= 1e-3`, `maxAbs=0.000122`, `0` NaNs.
  - `ncF16Ro` (`litPx=17724`): `100% <= 1e-3`, `maxAbs=0.000244`, `0` NaNs.
  - `ncCustomSector` (`sectorDeg=[10, 40]` `else` branch, `litPx=17827`): `100% <= 1e-3`, `maxAbs=0.000122`, `0` NaNs.
- **Sequential `chromium-isolated --no-file-parallelism` browser tests (`5/5` files, `6/6` PASS):**
  - `src/arch-sunbeams/pass.browser.test.ts`: `1/1` PASS (`227ms`, total `1.84s`).
  - `src/chord-arc/pass.browser.test.ts`: `1/1` PASS (`236ms`, total `1.61s`).
  - `src/craft-slipstream/pass.browser.test.ts`: `1/1` PASS (`96ms`, total `1.55s`).
  - `src/nacreous-clouds/pass.browser.test.ts`: `2/2` PASS (`345ms`, total `1.69s`, `1080p high CPU encode: norm=0.0175 ms/frame, raw=0.0175 ms, factor=1.00, f16=true, software=false`).
  - `src/wgsl/wgsl-compile.browser.test.ts`: `1/1` PASS (`43ms`, total `992ms`).

### Post-Log Verification Scope

After writing this log file and checking against `origin/main`, run and verify `RC=0` across:
- `biome check` on all 8 touched `.ts` files
- `pnpm --filter @arcward/render exec tsc --noEmit`
- `pnpm --filter @arcward/render exec vitest run --project node` (targeted 4 directories + full `@arcward/render` node suite)
- `node --experimental-strip-types tools/check/src/cli.ts`
- `pnpm --filter @arcward/web run build`
- `#8544` IP diff check and clean `git merge-tree --write-tree` vs latest `origin/main`
