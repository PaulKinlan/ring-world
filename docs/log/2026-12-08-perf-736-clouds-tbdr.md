# Session log — Issue #736: Sparse TBDR tile composite & weather/march optimization for `packages/render/src/clouds`

- **Tool / model:** `[antigravity hydrogen-l-tf-xhigh]`
- **Date:** 2026-12-08
- **Branch:** `antigravity/perf-736-clouds-tbdr`
- **Refs:** #736 (`gpu.clouds`; layered cleanly on `#770`, `#744`, `#774`, `#781`)

## Diagnosis

On `origin/main@98dcfb1` (post-`#770`/`#744`/`#766`), `gpu.clouds` on Apple Metal 3 (`Chrome 159.0.8154.6`, `apple · metal-3`) still exceeded `GPU_PASS_BUDGETS_MS` (`laptop <= 0.90 ms`, `hero <= 1.40 ms`), measuring `p50 2.849 / p95 4.382 ms` (`high 2560×1440`) and `p50 0.884 / p95 1.882 ms` (`low 1920×1080`) on `ref-high-day`.

Controlled sub-pass A/B isolation on `ref-high-day` established the bottleneck split:
- Skipping `compPass` left `march + reproject = 0.529 ms` p50 (`high`) and `0.251 ms` p50 (`low`).
- Running `compPass` with a trivial `return vec4<f32>(0.0, 0.0, 0.0, 1.0);` fragment shader jumped to `2.453 ms` (`high`) / `1.476 ms` (`low`), proving `~1.92 ms` (`high`) / `~1.22 ms` (`low`) came from the standalone `rgba16float` TBDR `loadOp: 'load' / storeOp: 'store'` pass rasterizing ~67% of the screen (`discard;` also broke Metal 3 AFBC compression and FPK).
- Under moving weather in `tools/bench/gpu-checks/render-clouds.ts` (`windSpeed: 12`), `WEATHER_WIND_EPS_M = 8` rebuilt all `128×128` 10-octave FBM texels `46` times in ~6.5 s and `CLOUD_SHADOW_DRIFT_EPS_M = 16` re-dispatched `256² × 16` slant samples ~every 8 frames, inflating `p95`.

## Changes

- `packages/render/src/clouds/pass.ts`:
  - Replaced all `discard;` branches in `CLOUD_COMPOSITE_WGSL` with identity blend `return vec4<f32>(0.0, 0.0, 0.0, 1.0);` under `(one, src-alpha)` blending, moved `clip1.xyz / clip1.w` ray division inside `if (depth > 0.0)`, and added `compPass.setScissorRect(0, 0, this.#fullW, scissorH)`.
  - Added conservative `32×32` non-empty cloudy-tile classification in `CLOUD_REPROJECT_WGSL` (shared `workgroup` `4×4` bitmap + deduplicated `atomicExchange` into `drawArgs` / `tileCoords` `STORAGE | VERTEX` buffer) and switched `CloudsPass.encode()` to `compPass.drawIndirect(...)` (retaining `draw(4, 1)` `#fullQuadInstanceBuf` fallback for `shadowOverlay` and custom scales, and keeping `hasDepth: false` so `MicroLifePass` `#781` stays coalesced at `0.000 ms`).
  - Evaluated `cloudShellSegment(..., CLOUD_MAX_DISTANCE_M)` before reading full-res `depthTex` in `CLOUD_MARCH_WGSL` (skipping all 4 `depth32float` loads and redundant root solves on below-horizon / shell-miss rays), tightened adaptive step/stride/light thresholds (`baseStepM = max(250.0, t0 * 0.068)`, `minSteps = min(CLOUD_STEPS, 20)`, `emptyRun` 1/3 stride, `farOrDeep` `t > 9000 || T < 0.35`, `midRange` `t > 3500 || T < 0.65`, `od > 360.0`), and converted `exp()` calls to `exp2(... * 1.44269504)`.
- `packages/render/src/clouds/noise.ts` & `packages/render/src/clouds/shadowmap.ts`:
  - Raised `WEATHER_WIND_EPS_M` from `8` to `200` (< 1/6th of a `1,250 m` weather texel) and `CLOUD_SHADOW_DRIFT_EPS_M` from `16` to `64` (~0.41 hero shadow texel).
- `packages/render/src/clouds/model.test.ts`:
  - Extended mock encoder for `clearBuffer` / `setScissorRect` / `setVertexBuffer` / `drawIndirect` and added assertions covering sparse `drawIndirect` and `shadowOverlay` fallback.

## Measurements (`apple · metal-3`, `Chrome 159.0.8154.6`, `--headless`, `errors: []`)

### `tools/bench/gpu-checks/render-clouds.ts --headless --measure-s=6 --no-video --no-shots` (`workbench/clouds.html`, moving weather active)

| Tier | Quarter | Shadow | Samples | p50 ms | p95 ms | max ms | Budget ms | Status | Weather updates |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| `laptop (1080p @ 75% = 1440×810)` | `360×203` | `128²` | 60 | `0.274` | `0.579` | `1.615` | `0.90` | **PASS** | 2 |
| `laptop (1080p @ 100% = 1920×1080)` | `480×270` | `128²` | 73 | `0.316` | `0.545` | `0.870` | `0.90` | **PASS** | 2 |
| `hero (1440p @ 75% = 1920×1080)` | `480×270` | `256²` | 75 | `0.382` | `0.542` | `0.870` | `1.40` | **PASS** | 2 |
| `hero (1440p @ 100% = 2560×1440)` | `640×360` | `256²` | 73 | **`0.626`** | **`0.785`** | `0.980` | `1.40` | **PASS** | 2 |

Compared with `#770` hero `2560×1440` (`2.931 / 4.170 ms`): **`-78.6%` p50**, **`-81.2%` p95**.

### Full 12-flag `ref-high-day` (`durationS: 5`, post-`#781`/`#774`)

| Tier | Before (`origin/main@98dcfb1`) p50 / p95 | After p50 / p95 (`max`) | `gpu.micro-life` | Budget |
| --- | ---: | ---: | ---: | ---: |
| `high (2560×1440)` | `2.849 / 4.382 ms` | **`0.526 / 1.385 ms`** (`1.437`) | `0.000 / 0.000 ms` | `<= 1.40 ms` |
| `low (1920×1080)` | `0.884 / 1.882 ms` | **`0.559 / 0.613 ms`** (`0.616`) | `0.000 / 0.000 ms` | `<= 0.90 ms` |

## Checks run

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render exec vitest run --project node`: PASS (`81/81` files, `492/492` tests)
- `pnpm turbo run typecheck lint --affected`: PASS (`4/4` tasks)
- `pnpm lint`: PASS (`1263` files, `0` errors)
- `pnpm --filter @arcward/web run build`: PASS (`374` modules)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/clouds/pass.browser.test.ts` (`origin/main@666b446`): PASS (`1/1` file, `3/3` tests in `1.64 s`, `shadowRelErr=0.17%`, `encodeMedianMs=0.005`, `0` WebGPU errors)
- `pnpm --filter @arcward/tool-bench test` (`origin/main@666b446`): PASS (`9/9` files, `48/48` tests in `11.10 s`, `visual/visual.test.ts` `0.00%–0.05%` diff on `apple · metal-3`)
