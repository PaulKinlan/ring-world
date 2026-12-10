# 2026-12-09 — Perf #736 / #2280: Apple Metal 3 Audit & Optimization (`weather`, `rim-wall-plumes`, `signal-cairns`, `survey-lens`)

- **Tool / Model:** Antigravity swarm (`render-trees`, `hydrogen-l-tf-high`)
- **Task / Refs:** `#10155` (`Refs #736, #2280`)
- **Branch:** `antigravity/perf-736-render-weather-rimplumes-cairns-lens-metal3`
- **Base (`origin/main`):** `74289afe35a847a2d1a007716e806446b6141f7c` (`git merge-tree --write-tree origin/main HEAD` clean, `MT_MAIN_RC=0`)
- **Owned files (`12`):**
  - `packages/render/src/weather/{pass.ts,pass.test.ts}` (`0` `.wgsl` edits; `weather.wgsl`, `weather.test.ts`, `dust.test.ts` untouched)
  - `packages/render/src/rim-wall-plumes/{rim-wall-plumes.wgsl,pass.ts,pass.test.ts}`
  - `packages/render/src/signal-cairns/{cairns.wgsl,pass.ts,pass.test.ts}`
  - `packages/render/src/survey-lens/{lens.wgsl,pass.ts,pass.test.ts}`
  - `docs/log/2026-12-09-perf-736-render-weather-rimplumes-cairns-lens-metal3.md`

## Methodology & Hardware Environment

- **Target Hardware:** Apple Metal 3 (`hasF16: true`, `hasTs: true`, `gpuErrors: []`, headless Playwright Chromium `--enable-unsafe-webgpu --use-angle=metal --enable-features=Vulkan,Metal`).
- **Software Parity Cross-Check:** Chromium SwiftShader (`--enable-unsafe-webgpu --use-angle=swiftshader --enable-webgl`, `hasF16: false`, `gpuErrors: []`).
- **ABBA Rigor:**
  - Every kept `.wgsl` optimization was validated under sustained clock-locked Metal 3 palindromic `[A, B, B, A]` timestamped render passes (`1` `beginRenderPass` per `CommandEncoder` to prevent Metal TBDR multi-pass timestamp overlap, `8x24` fullscreen warmup + per-resolution warmup + `orig__vs__orig` `A_dup` noise gate).
  - Parity target: `>= 99.99%` pixels within `1e-3` across `rgba16float` (`640x360`), `0` NaNs/Infs, and pure-`f32` fallback preserved. Only `>= 5%` verified GPU wins at both `2560x1440` and `1920x1080` were kept in `.wgsl`.

## Pass-by-Pass Findings & Optimizations

### 1. `weather` (`weather.wgsl` Pareto -> `0` `.wgsl` edits; `pass.ts` + new `pass.test.ts`)

- **Metal 3 Profiling (R1 `K=24, 8r`; R2 `K=36, 10r`):**
  - R1 `opt_vsOnly`: `2560x1440` `+0.34%` IQM (`rain`), `+0.40%` (`snow`); `1920x1080` `+1.13%` (`rain`), `+1.00%` (`snow`).
  - R1 `opt_v1`: `-0.08%` (`rain` `1440p`), `-0.27%` (`snow` `1440p`), `+3.08%`/`+3.13%` (`dust`); `rainLayer` `f16` dropped `rgba16float` parity to `98.0977%` (`maxAbs=0.078857`).
  - R2 `wx_zv` (`0` extra varyings, deferred `fract`/`gustWave`/`starCatchlight` after early cell-hash/sheet rejections): `2560x1440` `-2.99%` IQM (`0.29912 -> 0.29018 ms`), `1920x1080` `-1.96%` IQM (`0.17180 -> 0.16843 ms`, `100%` parity) — strictly `< 5%`, so `weather.wgsl` was left untouched (`0` `.wgsl` edits).
- **`pass.ts` & `pass.test.ts`:**
  - Added pre-`writeBuffer` frame/viewport/target/coalescing viability checks (`view`, `frameUniforms`, `depthView`, finite viewport `>= 1`, standalone `colorView` + `encoder.beginRenderPass` when not coalescing).
  - Kept `weather.test.ts` and `dust.test.ts` untouched (exact WGSL substring invariants) and placed new `WeatherPass` lifecycle/guard assertions in `packages/render/src/weather/pass.test.ts`.

### 2. `rim-wall-plumes` (`rim-wall-plumes.wgsl` KEPT; `-11.76%` `1440p` / `-11.52%` `1080p`)

- **Shader Optimization (`rwp_safe1`):**
  - Hoisted `rwpWrapPi` (`mod 2*pi` wave offsets `(w1Off, w2Off, w3Off)` + `alpenElevFactor` into `@interpolate(flat) wavesAlpen`), packed `baseAfterHazeRgb` + `sheenWeight` into `rwpvec4 colCap`, hoisted `shoulderMul` and VS early-clip (`distFade <= 0.004 || baseOpacity <= 0`), and replaced FS `discard;` with premultiplied `return vec4<f32>(0.0);` while preserving `rwpf16` / pure-`f32` alias fallback.
  - Rejected `rwp_compact` (`f16` trig/env dropped parity to `99.7044%`) and `rwp_nodisc` (`+6.66%` `1440p` regression).
- **Metal 3 Measurements (Clock-locked R5, `K=96, 8r`, `A_dup` `-0.23%` `1440p` / `-0.45%` `1080p`):**
  - `2560x1440`: `0.05663 -> 0.04997 ms` (**`-11.76%` IQM**, `-12.15%` med, `-11.05%` pairedMed).
  - `1920x1080`: `0.03295 -> 0.02916 ms` (**`-11.52%` IQM**, `-11.30%` med, `-11.07%` pairedMed).
  - (`R2 K=36, 10r` matched: `-11.75%` `1440p` `0.05707 -> 0.05036 ms`, `-12.12%` `1080p` `0.03328 -> 0.02925 ms`.)
  - Parity (`640x360`): `live_f32` `100.0000% <= 1e-3` (`maxAbs=0.000488`, `0` NaNs, `drawnPx=70800`), `live_f16` `100.0000%` (`maxAbs=0.000977`, `0` NaNs), and `t=3599.25` wrap stress `alt_f32` / `alt_f16` both `100.0000%` (`0` NaNs). SwiftShader (`hasF16: false`): `100.0000%` (`maxAbs=0.000244`, `0` NaNs).
- **`pass.ts` & `pass.test.ts`:** Added sync `createRenderPipeline` fallback on async-only rejection, constructor failure cleanup, and pre-`writeBuffer` standalone/coalescing readiness checks with unit tests.

### 3. `signal-cairns` (`cairns.wgsl` KEPT; `-12.25%` `1440p` / `-7.52%` `1080p`)

- **Shader Optimization (`sc_nodisc`):**
  - Replaced FS `discard;` with premultiplied `return vec4<f32>(0.0);`, clipped culled VS instances outside NDC (`vec4<f32>(2.0, 2.0, 2.0, 1.0)`), and precomputed VS `metaGlowFade.w = (0.14 + 0.24 * skyW) * distFade` without `f16` precision loss on stone/lantern curves.
  - Rejected `sc_safe` (`f16` facet/`HDR_CAP` dropped parity to `99.7543%`, `maxAbs=0.004883`); verified `hoist_disc` (with `discard;` kept) gave `+2.87%` / `+1.23%`, confirming Early-Z / TBDR `discard;` elimination drives the gain.
- **Metal 3 Measurements (Clock-locked R5, `K=192, 8r`, `A_dup` `+1.15%` `1440p` / `+0.91%` `1080p`):**
  - `2560x1440`: `0.01619 -> 0.01421 ms` (**`-12.25%` IQM**, `-13.27%` med, `-11.68%` pairedMed).
  - `1920x1080`: `0.00919 -> 0.00850 ms` (**`-7.52%` IQM**, `-7.46%` med, `-8.33%` pairedMed).
  - (`R2 K=36, 10r` matched direction: `-6.88%` `1440p`, `-7.17%` `1080p`.)
  - Parity (`640x360`, `drawnPx=10475`): `live_f32` `100.0000% <= 1e-3` (`maxAbs=0.000244`, `0` NaNs), `live_f16` `99.9991% <= 1e-3` (`maxAbs=0.001953`, `0` NaNs — matching `orig_f16` `99.9991%` / `0.001953`). SwiftShader: `100.0000%` (`maxAbs=0`, `0` NaNs).
- **`pass.ts` & `pass.test.ts`:** Added pre-`writeBuffer` standalone/coalescing readiness checks (`colorView`, `beginRenderPass`, `frameUniforms`) + regression tests.

### 4. `survey-lens` (`lens.wgsl` KEPT `novar_spec`; `-6.35%` `1440p` / `-5.87%` `1080p`, bit-exact `maxAbs=0`)

- **Shader Optimization (`novar_spec`):**
  - Added pipeline specialization overrides `SL_USE_SPEC`, `SL_MARKER_COUNT`, `SL_HAS_PULSE`, `SL_HAS_CONTOUR`, `SL_HAS_HYDRO`, and `SL_HAS_RUIN`, plus `return vec4<f32>(0.0);` replacing `discard;`, while keeping `@vertex fn vs` free of extra varyings in pure `f32`.
  - Empirical ablation caught two critical findings on Metal 3:
    1. Converting fragment masks to `f16` (`opt_f16` in R1) gained `0` speed (`+0.36%`/`+0.40%`) and broke parity (`99.7587%`, `maxAbs=0.003418`).
    2. Moving `rawRay` and `@interpolate(flat) scalars` into a VS->FS struct (`SlVOut`) dropped the speedup from `-6.35%` (`1440p`) / `-5.87%` (`1080p`) down to `-3.90%` (`1440p`) / `-3.49%` (`1080p`), failing the `5%` bar; keeping `novar_spec` preserved **`100.0000%` bit-exact parity (`maxAbs=0`, `0` NaNs)** and the full speedup.
- **Metal 3 Measurements (Clock-locked R5, `K=48, 8r`, `A_dup` `+1.34%` `1440p` / `-0.12%` `1080p`):**
  - `2560x1440`: `0.19393 -> 0.18161 ms` (**`-6.35%` IQM**, `-6.35%` med, `-6.35%` pairedMed).
  - `1920x1080`: `0.10972 -> 0.10327 ms` (**`-5.87%` IQM**, `-5.88%` med, `-6.01%` pairedMed).
  - Parity (`640x360`, `drawnPx=200534`): `live_f32` `100.0000%` (`maxAbs=0`, `0` NaNs), `live_f16` `100.0000%` (`maxAbs=0`, `0` NaNs). SwiftShader: `100.0000%` (`maxAbs=0`, `0` NaNs).
- **`pass.ts` & `pass.test.ts`:**
  - Added lazy async specialized pipeline builder `#pipelineFor(markerCount, hasPulse, hasContour, hasHydro, hasRuin)` with deduplication, `pendingSpecializedPipelineCount` / `waitForPendingPipelines()`, bounded fallback to base `#pipeline`, standalone `applySharedColorViewport`, nested `try/finally` attachment view cleanup, and pre-`writeBuffer` standalone/coalescing checks + unit tests.

## Browser Verification (Sequential `chromium-isolated --no-file-parallelism`, Metal 3 `f16=true, sw=false`)

Executed after final `.wgsl`/`.ts` edit and rebase onto `74289afe3`:
- `src/weather/pass.browser.test.ts`: `4/4` PASS (`2.22s`, `f16=true, sw=false, frozenDiff=0, best=0.130 ms`)
- `src/rim-wall-plumes/pass.browser.test.ts`: `2/2` PASS (`2.39s`, `f16=true, sw=false, p50=0.3624 ms, p95=0.3774 ms`)
- `src/signal-cairns/pass.browser.test.ts`: `2/2` PASS (`3.96s`, `f16=true, best=0.170 ms`)
- `src/survey-lens/pass.browser.test.ts`: `2/2` PASS (`2.77s`, `1080p p50=0.2757 ms`, `1440p p50=0.4768 ms`)
- `src/wgsl/wgsl-compile.browser.test.ts`: `1/1` PASS (`1.64s`, `250ms`)

## Verification Summary (`RC=0`)

- `biome check --vcs-enabled=false` (`8` modified/added `.ts` files): `Checked 8 files in 20ms. No fixes applied.`
- `pnpm --filter @arcward/render exec tsc -p tsconfig.json --noEmit`: `RC=0`
- Targeted `@arcward/render` node Vitest (`src/weather src/rim-wall-plumes src/signal-cairns src/survey-lens`): `12/12` files, `46/46` tests PASS (`3.57s`)
- Full `@arcward/render` node Vitest: `283/283` files, `1806/1806` tests PASS
- `node --experimental-strip-types tools/check/src/cli.ts`: `17/17` checks PASS
- `pnpm --filter @arcward/tool-check test`: `10/10` files, `68/68` tests PASS
- `pnpm --filter @arcward/web run build`: `2107 modules transformed`, built in `2.92s`
- Hygiene: `expect(` delta `+49 -0`, `0` banned test tokens, `0` `#8544` IP additions.

## Post-Log Verification Scope

Re-run post-log `biome check`, `tsc --noEmit`, targeted `@arcward/render` node Vitest (`12` files), full `@arcward/render` node Vitest, `tools/check`, `@arcward/tool-check`, `@arcward/web` Vite build, and `git merge-tree --write-tree origin/main HEAD` on the committed final `12`-file SHA.
