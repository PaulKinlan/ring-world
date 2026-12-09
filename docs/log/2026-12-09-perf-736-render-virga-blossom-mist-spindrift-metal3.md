# 2026-12-09 — Phase-4 Real Apple Metal 3 X-Ray & Optimization (`CloudVirgaPass`, `CanopyMistPass`, `BlossomDriftPass`, `AlpineSpindriftPass`)

**Tool / Model:** `[antigravity gemini-flash-next]`
**Task / Refs:** `Refs #736, #2280`
**Branch:** `antigravity/perf-736-render-virga-blossom-mist-spindrift-metal3`

## Summary

Executed 4-round sub-stage X-Ray ablation (`K=6 -> K=32` clock-locked ABBA with `rgba16float` parity at `2560x1440` and `1920x1080`) on real Apple Metal 3 hardware (`apple metal-3`, `hasF16: true`, `hasTimestamp: true`, `errors: []`):

- **Kept `>= 5%` Metal 3 wins:** `CloudVirgaPass` (`-23.68%` p10 / `-9.69%` p50 / `-5.66%` iqm @ `1440p`; `-23.10%` p10 / `-9.19%` p50 / `-5.57%` iqm @ `1080p`; `99.9978%` / `99.9973% <= 1e-3` vs `f32` golden, `0` NaNs) and `CanopyMistPass` (`-20.54%` p10 / `-7.46%` p50 / `-5.56%` iqm @ `1440p`; `-20.61%` p10 / `-12.58%` p50 / `-6.04%` iqm @ `1080p`; `99.9986%` / `99.9983% <= 1e-3` vs `f32` golden and `99.9984%` / `99.9979%` vs live baseline, `0` NaNs). Pure-`f32` fallbacks (`buildCloudVirgaShaderWgsl(false)`, `buildCanopyMistShaderWgsl(false)`) preserved and improved (`-11.16%..-13.66%` p10 @ `>= 99.9999% <= 1e-3`).
- **Pareto-optimal WGSL left untouched (`0` shader churn):** `BlossomDriftPass` (`xrayMinPass` ceiling `-2.53%` pairedMed / `-3.77%` iqm @ `1440p`, `-4.04%` pairedMed @ `1080p` on `0.0024-0.0055 ms`) and `AlpineSpindriftPass` (`asOptF16` VS phase hoist + `f16` FS measured `-2.99%` pairedMed @ `1440p`, `-4.00%` pairedMed @ `1080p` on `0.017-0.048 ms`).
- **Mandatory `pass.ts` & test hygiene across all 4 passes (`0` edits to `placement.ts` or `packages/core`):** Added standalone 5-arg `applySharedColorViewport` on `beginRenderPass` inside nested `try/finally`, added missing `!ctx?.view || !ctx.frameUniforms || !ctx.encoder` and standalone target/method guards, cleared attachment views in `cloud-virga` and `canopy-mist` `#destroyResources()`, and added standalone HiFi-TAA (`640x360` + invalid-dim fallback) + guard unit tests in all 4 `pass.test.ts` files.

## Real Apple Metal 3 X-Ray & ABBA Measurements

Hardware: Chromium headless WebGPU on `apple metal-3` (`shader-f16: true`, `timestamp-query: true`, `--enable-dawn-features=disable_timestamp_query_quantization`, `errors: []`). Parity checked on `rgba16float` against both `live` (`origin/main`) and pure-`f32` golden truth.

### 1. `CloudVirgaPass` (`packages/render/src/cloud-virga/cloud-virga.wgsl`)

- **R2 Sub-Stage X-Ray (`K=24`, `1440p` / `1080p`):**
  - `xrayMinPass` (minimal VS+FS): `-29.09%` iqm (`-81.37%` p10) @ `1440p`; `-29.09%` iqm (`-81.15%` p10) @ `1080p`.
  - `xrayMinFs` (real VS + minimal FS): `-20.92%` iqm (`-65.48%` p10) @ `1440p`; `-21.79%` iqm (`-64.58%` p10) @ `1080p`.
  - `noTrig` / `noLit`: `-7.03%` / `-1.50%` iqm (`-20.21%` / `-6.10%` p10) @ `1440p`; `-5.01%` / `-0.60%` iqm (`-19.32%` / `-5.73%` p10) @ `1080p`.
  - Note: `origin/main` `f16` varyings (`VOut.uvDensMie`/`streakInfo` as `vec4<f16>`) drifted to `99.3877%` vs `f32` golden (`gt1e3 = 22,572`, `maxAbs = 0.002441` at `1440p`) due to `streakFreq * CV_TAU` quantization in `f16`. Moving `uvPhases` and pre-wrapped base streak phases to `vec4<f32>` eliminates that drift while keeping lighting/compositing in `cvf16`.
- **R4 Kept Optimization (`cvHybridPoly`, `K=32`, `n=48`):**
  - Hoisted `tailCutoff` & `alphaScale` (`shapeData: vec4<f32>`) and pre-wrapped linear streak phases `uvPhases: vec4<f32>(u, v, phA, phB)` into `vs`, simplified horizontal bell envelope via `min(u, 1.0 - u)`, kept `hEnv`/`vEnv` smoothsteps in `f32`, replaced two SFU `sin()` calls with vectorized degree-5 minimax sine `cvFastSinV2`, removed all 3 `discard;` / early-return branches via premultiplied-no-op `select`, and ran `streakMod` + forward-Mie lighting + RGB premul in `cvf16`/`vec3<cvf16>`.
  - `2560x1440` (`live_f16`): `p10` `0.0646 -> 0.0493 ms` (`-23.68%`), `p50` `0.1599 -> 0.1444 ms` (`-9.69%`), `iqm` `0.1325 -> 0.1250 ms` (`-5.66%`), `pairedMed -5.67%`; vs `f32` golden `99.997803% <= 1e-3` (`gt1e3 = 81`, `maxAbs = 0.002014`, `0` NaNs).
  - `1920x1080` (`live_f16`): `p10` `0.0368 -> 0.0283 ms` (`-23.10%`), `p50` `0.0903 -> 0.0820 ms` (`-9.19%`), `iqm` `0.0754 -> 0.0712 ms` (`-5.57%`), `pairedMed -5.60%`; vs `f32` golden `99.997251% <= 1e-3` (`gt1e3 = 57`, `maxAbs = 0.002014`, `0` NaNs).
  - `pure-f32` fallback (`cvF32Poly`): `1440p` `-13.66%` p10 / `-5.37%` p50 / `-3.28%` iqm (`99.999946%`, `gt1e3 = 2`); `1080p` `-13.26%` p10 / `-4.65%` p50 / `-3.32%` iqm (`100.000000%`, `gt1e3 = 0`, `maxAbs = 0.000244`).

### 2. `CanopyMistPass` (`packages/render/src/canopy-mist/canopy-mist.wgsl`)

- **R2 Sub-Stage X-Ray (`K=24`, `1440p` / `1080p`):**
  - `xrayMinPass`: `-18.50%` iqm (`-72.17%` p10) @ `1440p`; `-25.37%` iqm (`-71.53%` p10) @ `1080p`.
  - `xrayMinFs`: `-13.16%` iqm (`-58.50%` p10) @ `1440p`; `-18.87%` iqm (`-57.35%` p10) @ `1080p`.
  - `noTrig` / `noLit`: `-4.72%` / `+0.20%` iqm (`-23.77%` / `-9.66%` p10) @ `1440p`; `-3.02%` / `+0.35%` iqm (`-21.01%` / `-10.00%` p10) @ `1080p`.
- **R4 Kept Optimization (`cmHybridPoly`, `K=32`, `n=48`):**
  - Hoisted `alphaScale`/`dens` (`shapeData: vec4<f32>`) and pre-wrapped linear curl phases (`uvPhases: vec4<f32>`, folding `cos` into `sin` via `+0.25` turn) into `vs`, simplified `hEnv` with `min(u, 1.0 - u)` in `f32`, replaced `sin`/`cos` with `cmFastSinV2`, removed all 3 `discard;` / early-return branches, and ran `wispMod` + forward-Mie lighting + RGB premul in `cmf16`/`vec3<cmf16>`.
  - `2560x1440` (`live_f16`): `p10` `0.0224 -> 0.0178 ms` (`-20.54%`), `p50` `0.0523 -> 0.0484 ms` (`-7.46%`), `iqm` `0.0450 -> 0.0425 ms` (`-5.56%`), `pairedMed -5.14%`; parity `99.998400%` vs live (`gt1e3 = 59`) / `99.998589%` vs `f32` (`gt1e3 = 52`, `maxAbs = 0.00293`, `0` NaNs).
  - `1920x1080` (`live_f16`): `p10` `0.0131 -> 0.0104 ms` (`-20.61%`), `p50` `0.0310 -> 0.0271 ms` (`-12.58%`), `iqm` `0.0265 -> 0.0249 ms` (`-6.04%`), `pairedMed -5.62%`; parity `99.997926%` vs live (`gt1e3 = 43`) / `99.998312%` vs `f32` (`gt1e3 = 35`, `maxAbs = 0.00293`, `0` NaNs).
  - `pure-f32` fallback (`cmF32Poly`): `1440p` `-11.92%` p10 / `-1.63%` iqm / `-2.79%` pairedMed (`99.999919%`, `gt1e3 = 3`); `1080p` `-11.16%` p10 / `-5.38%` p50 / `-2.53%` pairedMed (`100.000000%`, `gt1e3 = 0`, `maxAbs = 0.000244`).

### 3. `BlossomDriftPass` & `AlpineSpindriftPass` (Pareto Optimal Shaders)

- **`BlossomDriftPass` (`blossom-drift.wgsl` untouched):** R2 `K=32` `xrayMinPass` measured `0.0036 -> 0.0036 ms` p10 (`-3.77%` iqm / `-2.53%` pairedMed @ `1440p`; `+8.33%` p10 / `-4.04%` pairedMed @ `1080p` on `0.0024-0.0031 ms`). `xrayMinFs` `-0.75%` / `+1.54%` pairedMed.
- **`AlpineSpindriftPass` (`alpine-spindrift.wgsl` untouched):** R2 `K=32` `xrayMinPass` `-12.15%` iqm @ `1440p` (`0.0107 ms`), `-12.28%` @ `1080p` (`0.0057 ms`). R3 `asOptF16` measured `-2.22%` iqm / `-2.99%` pairedMed (`99.9989%`) @ `1440p` and `-4.55%` p10 / `-4.00%` pairedMed (`99.9991%`) @ `1080p` (`< 5%`).

## Verification

- `./node_modules/.bin/biome check --write packages/render/src/{cloud-virga,blossom-drift,canopy-mist,alpine-spindrift}/`: `Checked 16 files in 24ms. No fixes applied.`
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: `0` errors.
- `(cd packages/render && ../../node_modules/.bin/vitest run --project node src/cloud-virga/ src/blossom-drift/ src/canopy-mist/ src/alpine-spindrift/)`: `4/4` files (`21/21` tests) passed (`blossom-drift` warm pack `0.0120 ms`, `canopy-mist` warm pack `0.0084 ms`).
- `(cd packages/render && ../../node_modules/.bin/vitest run --project chromium-isolated --no-file-parallelism src/cloud-virga/pass.browser.test.ts src/blossom-drift/pass.browser.test.ts src/canopy-mist/pass.browser.test.ts src/alpine-spindrift/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts)` on Apple Metal 3: `5/5` files (`9/9` tests) passed in `2.40s` (`blossom-drift p50=0.1033 ms p95=0.1042 ms`, `canopy-mist p50=0.1217 ms p95=0.1256 ms`, `cloud-virga p50=0.1432 ms p95=0.1559 ms`, `alpine-spindrift CPU=0.030 ms`, `wgsl-compile 1/1`; all `f16=true, sw=false`).
- `node tools/check/src/cli.ts`: `17/17` repo checks passed (`layers..pr-quality-guards`).
- `(cd apps/web && ../../node_modules/.bin/vite build)`: `1871` modules transformed, built in `923ms`.
- `#8544` IP check (`ZERO_IP_HITS`) and `git merge-tree --write-tree origin/main HEAD`: verified clean after final log commit before push.
