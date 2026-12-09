# Metal 3 Real-GPU Verification & Audit: M3–M5 WebGPU Passes (`SignalCairnsPass`, `EchoStonesPass`, `EcologyPass`, `SurveyLensPass`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`@render-post`)
- **Date:** 2026-12-09
- **Refs:** `#1696` (`SignalCairnsPass`), `#1720` (`EchoStonesPass`), `#1645` (`EcologyPass`), `#1617` (`SurveyLensPass`), `#736`, Closes `#1997`
- **GPU Adapter:** `apple · metal-3` (Headless Chromium + WebGPU `--enable-dawn-features=disable_timestamp_query_quantization`, `timestamp-query` enabled)

## Baseline Results (Pre-Optimization, `origin/main@e71481e3`)

### 1. Isolated Browser Tests (`vitest run --project chromium-isolated`)
- `src/signal-cairns/pass.browser.test.ts`: `2/2` PASS (`frame CPU+submit: best=0.175 ms`)
- `src/echo-stones/pass.browser.test.ts`: `3/3` PASS (`48-instance frame best=0.145 ms`)
- `src/ecology/pass.browser.test.ts`: `2/2` PASS (`frame CPU+submit: best=0.190 ms`)
- `src/survey-lens/pass.browser.test.ts`: `2/2` PASS, **BUT** timestamp probe exceeded `BUDGET_SURVEY_LENS_GPU_MS = 0.35 ms` at `2560x1440 hero`:
  - `1920x1080 laptop`: `p50=0.2068 ms p95=0.4185 ms` (`budget=0.35 ms`)
  - `2560x1440 hero`: **`p50=0.3597 ms` (OVER `0.35 ms`) `p95=3.5982 ms`**

### 2. Active-Geometry Metal 3 Probe (`probe-m3-m5.ts`, `warmup=16`, `samples=48`, 50% sloped terrain depth + 50% sky, `0` WebGPU/page errors)

| Pass & Active Configuration | `1920x1080 (low)` `p50 / p95 / max` (ms) | `2560x1440 (high)` `p50 / p95 / max` (ms) | Status vs Budget |
| --- | --- | --- | --- |
| `SignalCairnsPass` (`64` mixed cairns/beacons) | `0.0174 / 0.0397 / 0.1718` | `0.0258 / 0.2801 / 0.6566` | **PASS** (`<= 0.30 ms`) |
| `EchoStonesPass` (`48` monoliths + pulses, standalone) | `0.0294 / 0.1098 / 0.1841` | `0.0415 / 0.2149 / 0.3204` | **PASS** (`<= 0.30 ms`) |
| `EchoStonesPass` (`48` monoliths + pulses, coalesced `sharedDepth`) | `0.0299 / 0.1686 / 0.1838` | `0.0424 / 0.1960 / 0.2274` | **PASS** (`<= 0.30 ms`) |
| `EcologyPass` (`72` low / `128` high inst) | `0.0117 / 0.2015 / 0.3824` | `0.0123 / 0.1639 / 0.4277` | **PASS** (`~0.012 ms p50`) |
| `SurveyLensPass` (`standard`, 4 markers) | `0.1596 / 0.3128 / 1.6693` | `0.2892 / 0.9913 / 4.0049` | **p95 > 0.35 ms** |
| `SurveyLensPass` (`long-range`, 4 markers) | `0.1602 / 0.4334 / 1.9226` | `0.2820 / 1.0343 / 4.0441` | **p95 > 0.35 ms** |
| `SurveyLensPass` (`script-decoder`, 4 markers) | `0.1621 / 0.5371 / 1.2175` | `0.2889 / 1.0304 / 5.0356` | **p95 > 0.35 ms** |
| `SurveyLensPass` (`thermal-scanner`, 4 markers) | `0.1591 / 0.3134 / 0.9499` | `0.2827 / 1.0036 / 7.0242` | **p95 > 0.35 ms** |

All 4 passes verified `0` draws when dormant and passed visual inspection on `Renderer` screenshots (`01-signal-cairns.png` through `06-all-four-combined.png`).

## Investigation & Fix (`Closes #1997`)
Filed `#1997` for `SurveyLensPass` exceeding its `0.35 ms` Metal 3 budget at `2560x1440` (`0.3597 ms` full-screen depth in `pass.browser.test.ts`; `0.99–1.03 ms` `p95` across all 4 modes). Applying fragment optimization in `packages/render/src/survey-lens/lens.wgsl` (shared `baseC` clip-space incremental unprojection, branchless neighbor loads, single `cross` `inverseSqrt`, squared-distance marker culling before `sqrt`, slope/weight/reduced-motion gating, precomputed reciprocals, and transparent sky/far `discard`). Post-optimization Metal 3 numbers and pixel-diff validation to follow.
