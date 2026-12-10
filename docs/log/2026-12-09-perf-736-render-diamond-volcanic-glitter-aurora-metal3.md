# 2026-12-09 — Metal 3 X-Ray (`perf-736`): `diamond-dust`, `volcanic-embers`, `sun-glitter`, `rim-aurora`

- **Agent:** `[antigravity gemini-flash-next]` (`render-terrain`)
- **Branch:** `antigravity/perf-736-render-diamond-volcanic-glitter-aurora-metal3` (off `origin/main` `0d5dcfc2`)
- **Scope:** Strictly `packages/render/src/rim-aurora/{aurora.wgsl,pass.ts,pass.test.ts}` and this log (`0` edits to `diamond-dust/`, `volcanic-embers/`, `sun-glitter/`, `aurora.ts`, `placement.ts`, `packages/core`, `index.ts`, or `pnpm-lock.yaml`).

## Summary

Profiled all 4 assigned passes (`diamond-dust`, `volcanic-embers`, `sun-glitter`, `rim-aurora`) on Apple Metal 3 (`adapter: apple metal-3`, `hasF16: true`, `hasTimestamp: true`, `errors: []`, `0` NaNs across every candidate) at `2560x1440` and `1920x1080` with interleaved clock-locked ABBA frames (`n = 40` per side):

- **`RimAuroraPass` (`packages/render/src/rim-aurora/`): KEPT `-48.55%` / `-48.44%` Metal 3 Early-Z win + `pass.ts` hygiene.**
  - Removing all `4` `discard;` statements in `aurora.wgsl` (`return vec4<f32>(0.0);`, exact no-op under `'one'` / `'one'` additive blend and `depthWriteEnabled: false`) without a vertex depth query gained `-0.58%` (`1440p` occluded) / `+0.80%` (`1080p` occluded) because Metal 3 stalled on `readOnlyDepth`.
  - Adding `let depthDims = vec2<i32>(textureDimensions(depthTex, 0)); if (depthDims.x <= 0 || depthDims.y <= 0) { return out; }` in `vs()` and widening `binding 3` (`depthTex`) bind group layout visibility to `GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT` resolved the Metal 3 `readOnlyDepth` stall cleanly:
    - **Open sky (`0%` occluded, `ro-depth`, `ic = 96`, `vc = 4`):** `-48.55%` IQM at `2560x1440` (`0.2280 -> 0.1173 ms`), `-47.99%` IQM at `1920x1080` (`0.1321 -> 0.0687 ms`), `99.998861%` / `99.999180% <= 1e-3` (`maxAbs = 0.001953`, `0` NaNs).
    - **50% bottom-half occluded (`depth = 0.99`, `ro-depth`):** `-48.44%` IQM at `2560x1440` (`0.2019 -> 0.1041 ms`), `-48.06%` IQM at `1920x1080` (`0.1184 -> 0.0615 ms`), `99.999078%` / `99.999277% <= 1e-3` (`maxAbs = 0.001953`, `occBleeds = 0`, `0` NaNs).
    - **Pure-`f32` fallback (`ro-depth`, occluded):** `-49.83%` IQM at `2560x1440` (`0.2338 -> 0.1173 ms`) and `-48.20%` IQM at `1920x1080` (`0.1330 -> 0.0689 ms`), `100% <= 1e-3` vs live `f32` (`maxAbs = 0.000488` / `0.000977`, `occBleeds = 0`, `0` NaNs).
  - Resolved `sharedColorPass` & `sharedPipe` in `pass.ts` before checking `!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function'` so coalesced hosts never hit standalone-only attachment guards while invalid standalone frames skip cleanly prior to `queue.writeBuffer`.
- **`DiamondDustPass`, `VolcanicEmbersPass`, `SunGlitterPass`: LEFT 100% UNTOUCHED (`< 5%` win ceiling, `0` file churn).**

## Measurements (Apple Metal 3 ABBA, `n = 40` pairs per resolution)

### 1. `RimAuroraPass` (`packages/render/src/rim-aurora/`, `ic = 96`, `vc = 4`)

| Scenario | Res | Variant | A (p10 / p50 / IQM ms) | B (p10 / p50 / IQM ms) | dIQM | dP10 / dP50 | PairedMed | Parity `<= 1e-3` (maxAbs / NaNs) | Decision |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `auOcc` (`depth=0.99`) | `2560x1440` | `nodisc_hw` (no VS query) | 0.1075 / 0.3009 / 0.2591 | 0.1115 / 0.3043 / 0.2576 | -0.58% | +3.72% / +1.13% | +1.06% | 99.999078% (`0.001953`, `0` NaNs, `0` bleeds) | Rejected (`< 5%`) |
| `auOcc` (`depth=0.99`) | `1920x1080` | `nodisc_hw` (no VS query) | 0.0621 / 0.1729 / 0.1493 | 0.0651 / 0.1759 / 0.1505 | +0.80% | +4.83% / +1.74% | +0.61% | 99.999277% (`0.001953`, `0` NaNs, `0` bleeds) | Rejected (`< 5%`) |
| `auOpen` (`0%` occ) | `2560x1440` | **`nodisc_vsdepth` (KEPT)** | 0.1204 / 0.2263 / 0.2280 | 0.1156 / 0.1174 / 0.1173 | **-48.55%** | -3.99% / -48.12% | -35.63% | **99.998861%** (`gt1e3=42`, `0.001953`, `0` NaNs) | **KEPT** |
| `auOpen` (`0%` occ) | `1920x1080` | **`nodisc_vsdepth` (KEPT)** | 0.0705 / 0.1324 / 0.1321 | 0.0672 / 0.0687 / 0.0687 | **-47.99%** | -4.68% / -48.11% | -33.41% | **99.999180%** (`gt1e3=17`, `0.001953`, `0` NaNs) | **KEPT** |
| `auOcc` (`depth=0.99`) | `2560x1440` | **`nodisc_vsdepth` (KEPT)** | 0.1073 / 0.2002 / 0.2019 | 0.1026 / 0.1042 / 0.1041 | **-48.44%** | -4.38% / -47.95% | -35.22% | **99.999078%** (`gt1e3=34`, `0.001953`, `0` NaNs, `0` bleeds) | **KEPT** |
| `auOcc` (`depth=0.99`) | `1920x1080` | **`nodisc_vsdepth` (KEPT)** | 0.0617 / 0.1186 / 0.1184 | 0.0601 / 0.0617 / 0.0615 | **-48.06%** | -2.59% / -47.98% | -33.14% | **99.999277%** (`gt1e3=15`, `0.001953`, `0` NaNs, `0` bleeds) | **KEPT** |
| `auOcc` (`f32` fallback) | `2560x1440` | **`nodisc_f32` (KEPT)** | 0.1212 / 0.2261 / 0.2338 | 0.1152 / 0.1171 / 0.1173 | **-49.83%** | -4.95% / -48.21% | -38.83% | **100%** vs `f32` (`0.000488`, `0` NaNs, `0` bleeds) | **KEPT** |
| `auOcc` (`f32` fallback) | `1920x1080` | **`nodisc_f32` (KEPT)** | 0.0702 / 0.1319 / 0.1330 | 0.0672 / 0.0689 / 0.0689 | **-48.20%** | -4.27% / -47.76% | -39.42% | **100%** vs `f32` (`0.000977`, `0` NaNs, `0` bleeds) | **KEPT** |
| `auDepthless` (`AU_USE_HW_EARLY_Z=0`) | `2560x1440` | `nodisc_dl` (KEPT shared) | 0.1398 / 0.3983 / 0.3397 | 0.1480 / 0.4078 / 0.3495 | +2.88% | +5.87% / +2.39% | +1.27% | **99.998861%** (`gt1e3=42`, `0.001953`, `0` NaNs) | Depthless host path |
| `auDepthless` (`AU_USE_HW_EARLY_Z=0`) | `1920x1080` | `nodisc_dl` (KEPT shared) | 0.0812 / 0.2297 / 0.1966 | 0.0854 / 0.2335 / 0.2030 | +3.26% | +5.17% / +1.65% | +1.30% | **99.999180%** (`gt1e3=17`, `0.001953`, `0` NaNs) | Depthless host path |
| `auOpen` (R3 VS hoist) | `2560x1440` | `pal_f32_env_rays` | 0.1207 / 0.2503 / 0.2508 | 0.1407 / 0.1418 / 0.1421 | -43.34% | **+16.57%** / -43.35% | -24.16% | 99.993490% (`0.00293`) | Rejected (slower + `p10` reg) |
| `auOpen` (R3 VS hoist) | `2560x1440` | `pal_f16_env` | 0.1206 / 0.2425 / 0.2425 | 0.1322 / 0.1337 / 0.1337 | -44.87% | **+9.62%** / -44.87% | -27.20% | 99.960585% (`0.00293`) | Rejected (`< 99.99%` + slower) |
| `auOcc` (R1 `f16` FS) | `2560x1440` | `nodisc_vsdepth_f16` | 0.1066 / 0.1945 / 0.1959 | 0.0963 / 0.0975 / 0.0978 | -50.08% | -9.66% / -49.87% | -41.51% | 98.549561% (`0.004883`) | Rejected (`< 99.99%`) |
| `auOpen` (ceiling diag) | `2560x1440` | `triv_fs_open` | 0.1205 / 0.1352 / 0.1357 | 0.0264 / 0.0265 / 0.0266 | -80.40% | -78.09% / -80.40% | -79.79% | `null` | Diagnostic only |

### 2. Pareto Passes Left Untouched (`< 5%` Win Ceiling)

| Pass | Res | Variant | A (p10 / p50 / IQM ms) | B (p10 / p50 / IQM ms) | dIQM | Parity `<= 1e-3` (maxAbs / NaNs) | Decision |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `DiamondDustPass` (`ic=109`, `vc=6`) | `2560x1440` | `opt_f16` | 0.0190 / 0.0344 / 0.0315 | 0.0190 / 0.0345 / 0.0311 | -1.27% | 100% (`0.000977`, `0` NaNs) | Untouched (`< 5%`) |
| `DiamondDustPass` (`ic=109`, `vc=6`) | `1920x1080` | `opt_f16` | 0.0116 / 0.0191 / 0.0178 | 0.0119 / 0.0191 / 0.0181 | +1.69% | 100% (`0.000732`, `0` NaNs) | Untouched (`< 5%`) |
| `DiamondDustPass` (`ic=109`, `vc=6`) | `2560x1440` | `opt_f32` | 0.0194 / 0.0349 / 0.0321 | 0.0194 / 0.0350 / 0.0319 | -0.62% | 100% (`0.000732`, `0` NaNs) | Untouched (`< 5%`) |
| `DiamondDustPass` (`ic=109`, `vc=6`) | `1920x1080` | `opt_f32` | 0.0122 / 0.0196 / 0.0183 | 0.0124 / 0.0195 / 0.0181 | -1.09% | 100% (`0.000732`, `0` NaNs) | Untouched (`< 5%`) |
| `DiamondDustPass` (`ceiling`) | `2560x1440` | `triv_fs` | 0.0188 / 0.0338 / 0.0311 | 0.0181 / 0.0331 / 0.0297 | **-4.50%** | `null` | Ceiling `< 5%` |
| `VolcanicEmbersPass` (`ic=224`, `vc=6`) | `2560x1440` | `opt_f16` | 0.0193 / 0.0270 / 0.0253 | 0.0193 / 0.0262 / 0.0251 | -0.79% | 99.999946% (`0.001465`, `0` NaNs) | Untouched (`< 5%`) |
| `VolcanicEmbersPass` (`ic=224`, `vc=6`) | `1920x1080` | `opt_f16` | 0.0137 / 0.0166 / 0.0163 | 0.0133 / 0.0165 / 0.0163 | 0.00% | 100% (`0.000977`, `0` NaNs) | Untouched (`< 5%`) |
| `VolcanicEmbersPass` (`ic=224`, `vc=6`) | `2560x1440` | `opt_f32` | 0.0198 / 0.0261 / 0.0249 | 0.0192 / 0.0252 / 0.0250 | +0.40% | 100% (`0.000977`, `0` NaNs) | Untouched (`< 5%`) |
| `VolcanicEmbersPass` (`ic=224`, `vc=6`) | `1920x1080` | `opt_f32` | 0.0142 / 0.0166 / 0.0165 | 0.0139 / 0.0166 / 0.0166 | +0.61% | 100% (`0.000977`, `0` NaNs) | Untouched (`< 5%`) |
| `VolcanicEmbersPass` (`ceiling`) | `2560x1440` | `triv_fs` | 0.0193 / 0.0235 / 0.0246 | 0.0188 / 0.0233 / 0.0243 | **-1.22%** | `null` | Ceiling `< 5%` |
| `SunGlitterPass` (`ic=112`, `vc=6`) | `2560x1440` | `exp2_f16` | 0.1077 / 0.2954 / 0.2526 | 0.1082 / 0.2979 / 0.2535 | +0.36% | 99.961995% (`0.00293`) | Rejected (`< 99.99%` + no gain) |
| `SunGlitterPass` (`ic=112`, `vc=6`) | `1920x1080` | `exp2_f16` | 0.0641 / 0.1818 / 0.1550 | 0.0670 / 0.1780 / 0.1534 | -1.03% | 99.964844% (`0.00293`) | Rejected (`< 99.99%` + `< 5%`) |
| `SunGlitterPass` (`ic=112`, `vc=6`) | `2560x1440` | `remez_f16` | 0.1083 / 0.2939 / 0.2490 | 0.1048 / 0.2861 / 0.2460 | -1.20% | 99.962023% (`0.00293`) | Rejected (`< 99.99%` + `< 5%`) |
| `SunGlitterPass` (`ic=112`, `vc=6`) | `1920x1080` | `remez_f16` | 0.0651 / 0.1769 / 0.1521 | 0.0649 / 0.1764 / 0.1503 | -1.18% | 99.964651% (`0.00293`) | Rejected (`< 99.99%` + `< 5%`) |
| `SunGlitterPass` (`ic=112`, `vc=6`) | `2560x1440` | `exp2_f32` | 0.1070 / 0.2998 / 0.2606 | 0.1110 / 0.3046 / 0.2573 | -1.27% | 99.999457% (`0.00116`, `0` NaNs) | Untouched (`< 5%`) |
| `SunGlitterPass` (`ic=112`, `vc=6`) | `1920x1080` | `exp2_f32` | 0.0667 / 0.1820 / 0.1571 | 0.0679 / 0.1846 / 0.1587 | +1.02% | 99.999421% (`0.00116`, `0` NaNs) | Untouched (`< 5%`) |
| `SunGlitterPass` (`ic=112`, `vc=6`) | `2560x1440` | `remez_f32` | 0.1081 / 0.2916 / 0.2479 | 0.1041 / 0.2887 / 0.2479 | 0.00% | `null` | Untouched (`< 5%`) |
| `SunGlitterPass` (`ic=112`, `vc=6`) | `1920x1080` | `remez_f32` | 0.0648 / 0.1765 / 0.1535 | 0.0636 / 0.1728 / 0.1492 | -2.80% | `null` | Untouched (`< 5%`) |
| `SunGlitterPass` (`ceiling`) | `2560x1440` | `triv_fs_ro` | 0.1068 / 0.2123 / 0.1699 | 0.0256 / 0.1339 / 0.1282 | -24.54% | `null` | TBDR blend fill-rate ceiling |
| `SunGlitterPass` (`ceiling`) | `1920x1080` | `triv_fs_ro` | 0.0641 / 0.1271 / 0.1027 | 0.0151 / 0.0781 / 0.0774 | -24.63% | `null` | TBDR blend fill-rate ceiling |

## Verification (Post-Final-Edit)

- **Biome:** `./node_modules/.bin/biome check --write --vcs-enabled=false packages/render/src/rim-aurora/pass.ts packages/render/src/rim-aurora/pass.test.ts` -> `Checked 2 files in 8ms. No fixes applied.`
- **TypeScript:** `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit` -> `exit 0`
- **Node unit tests:** `./node_modules/.bin/vitest run --root packages/render --project node src/rim-aurora src/diamond-dust src/volcanic-embers src/sun-glitter` -> `4 passed (4)`, `14 passed (14)` (`[rim-aurora pack node] normalised=0.0020 ms`)
- **Web build:** `(cd apps/web && ../../node_modules/.bin/vite build)` -> `1879 modules transformed`, `✓ built in 1.03s`
- **Repo hygiene:** `node --experimental-strip-types tools/check/src/cli.ts` -> `17/17` checks passed (`exit 0`)
- **Metal 3 WebGPU browser tests (single-file `--project chromium-isolated --no-file-parallelism` under `[gpu-lock]`):**
  - `src/rim-aurora/pass.browser.test.ts` -> `1 passed (1)`, `2 passed (2)` (`gpu.rim-aurora 1080p high (f16=true, sw=false, instances=96): p50 = 0.3596 ms, p95 = 0.3723 ms (n=6)`)
  - `src/wgsl/wgsl-compile.browser.test.ts` -> `1 passed (1)`, `1 passed (1)`
