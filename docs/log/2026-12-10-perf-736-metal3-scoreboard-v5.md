# Apple Metal 3 Definitive Hardware GPU Scoreboard v5 (`origin/main@1ee2d4895`, Refs `#736`)

- **Date:** 2026-12-10
- **Tool / Model:** Antigravity (`@ui-craft`, `[antigravity gemini-4-neon-high]`)
- **Branch:** `antigravity/docs-736-metal3-scoreboard-v5` (branched from `origin/main@1ee2d489507d25302131daa9ec413a0263538087`)
- **Issue:** Refs `#736` (Definitive Post-Blitz Apple Metal 3 `shader-f16` Hardware Audit across all 6 flagship scenes)
- **Scope:** Strictly `docs/log/2026-12-10-perf-736-metal3-scoreboard-v5.md` (`0` code, test, shader, or config edits).

---

## 1. Reproducible Commands & Hardware Environment

Executed serialized under `[gpu-lock]` on Apple Silicon hardware (`darwin-arm64`, Headless Chrome `159.0.8154.6`, WebGPU adapter `apple · metal-3`, `isSoftwareAdapter: false`, `gpuMode: hardware`, unquantized hardware timestamps via `--enable-dawn-features=disable_timestamp_query_quantization`):

1. **Standard CLI 6-Scene Suite (`pnpm bench` + `tools/bench/src/scoreboard.ts`):**
   ```bash
   pnpm bench great-noon-walk great-forest-walk ref-high-day \
     macbook-great-bare-high macbook-coastal-high macbook-into-the-ground-high \
     --headless --duration 4 \
     --chrome-arg --enable-dawn-features=disable_timestamp_query_quantization \
     --out <scratch>/metal3-scoreboard-v5.json
   node --experimental-strip-types tools/bench/src/scoreboard.ts \
     <scratch>/metal3-scoreboard-v5.json --md <scratch>/metal3-scoreboard-v5.md
   ```
2. **Exact `1920x1080` Apples-to-Apples Suite** (matches pre-blitz `3ed3b1388` `great-noon-walk` `1920x1080 high` baseline; `pnpm bench` defaults desktop scenes without an explicit preset viewport to `1280x720`):
   - Same `runBenchmarks(...)` harness (`durationS: 4`, `headless: true`, unquantized timestamps) with `viewport: { width: 1920, height: 1080, deviceScaleFactor: 1 }` for `great-noon-walk`, `great-forest-walk`, and `ref-high-day`.

**Reliability:** **`0` WebGPU, page, or console errors** across all 6 default scenes and all 3 `1920x1080` scenes (`9/9` hardware runs clean).

---

## 2. Executive Summary — All 6 Flagship Scenes (`origin/main@1ee2d4895`)

All `6/6` flagship scenes **PASS** their full-frame GPU budgets (`8.0 ms` laptop / `12.0 ms` hero) with **`3.45 ms` to `6.37 ms` of headroom**, including `2429x1518` MacBook Retina scenes:

| Scene | Tier | Resolution (`out` -> `settled internal`) | `firstFrame` (ms) | `gpu.frame` `p50 / p95` (ms) | Total `gpu.*` `p50` (ms) | Sum `p95` (ms) | Frame Budget (ms) | Headroom (ms) | Frame Verdict | Errors |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| `great-noon-walk` (`1080p`) | `high` | `1920x1080` -> `1920x1080` | 568 | `5.535 / 10.505` | **6.210** | 12.049 | 12.0 | **-5.790** | **pass** | 0 |
| `great-forest-walk` (`1080p`) | `low` | `1920x1080` -> `1440x810` | 1372 | `3.347 / 8.687` | **3.835** | 9.435 | 8.0 | **-4.165** | **pass** | 0 |
| `ref-high-day` (`1080p`) | `high` | `1920x1080` -> `1920x1080` | 725 | `8.346 / 10.153` | **8.550** | 11.151 | 12.0 | **-3.450** | **pass** | 0 |
| `macbook-great-bare-high` | `high` | `2880x1800` -> `2429x1518` | 535 | `6.750 / 7.415` | **7.155** | 8.122 | 12.0 | **-4.845** | **pass** | 0 |
| `macbook-coastal-high` | `high` | `2880x1800` -> `2429x1518` | 556 | `6.891 / 8.736` | **7.244** | 10.333 | 12.0 | **-4.756** | **pass** | 0 |
| `macbook-into-the-ground-high` | `high` | `2880x1800` -> `2429x1518` | 733 | `8.055 / 10.172` | **8.537** | 11.522 | 12.0 | **-3.463** | **pass** | 0 |

*(Default `1280x720` CLI run reference: `great-noon-walk` `5.629 ms` [-6.371 ms pass], `great-forest-walk` `960x540` `2.973 ms` [-5.027 ms pass], `ref-high-day` `7.789 ms` [-4.211 ms pass]; all `0` errors.)*

---

## 3. Direct Apples-to-Apples Delta vs Pre-Blitz Baseline (`3ed3b1388` -> `1ee2d4895`)

Scene: **`great-noon-walk`** (`1920x1080 high`, `apple · metal-3`, unquantized hardware timestamps), capturing all 16 `#736` Metal 3 `shader-f16` & pass optimizations landed since `3ed3b1388` (`docs/log/2026-12-10-perf-2280-post-autoexposure-timer-and-scoreboard.md`):

| Pass | Pre-Blitz `3ed3b1388` `p50` (ms) | Post-Blitz `1ee2d4895` `p50` (ms) | Delta (ms) | Delta (%) | Budget (ms) | Verdict Change |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| **Total `gpu.*` `p50`** | **8.271** | **6.210** | **-2.061** | **-24.9%** | 12.000 | **pass -> pass** (-5.790 ms) |
| **Steady `gpu.*` `p50`** *(excl. boot `tonemap`)* | **8.028** | **5.963** | **-2.065** | **-25.7%** | 12.000 | **pass -> pass** |
| `gpu.terrain` *(coalesced color pass)* | 3.576 | **2.440** | **-1.136** | **-31.8%** | 2.200 | over (+1.376 -> +0.240 ms) |
| `gpu.prepass` | 1.628 | **1.311** | **-0.317** | **-19.5%** | 0.400 | over (+1.228 -> +0.911 ms) |
| `gpu.water` | 0.685 | **0.545** | **-0.140** | **-20.4%** | 1.200 | pass -> **pass** |
| `gpu.resolve` | 0.628 | **0.484** | **-0.144** | **-22.9%** | 0.600 | **over -> pass** |
| `gpu.clouds` | 0.487 | **0.420** | **-0.067** | **-13.8%** | 1.400 | pass -> **pass** |
| `gpu.reflections` | 0.300 | **0.277** | **-0.023** | **-7.7%** | 0.500 | pass -> **pass** |
| `gpu.post` | 0.275 | **0.231** | **-0.044** | **-16.0%** | 0.600 | pass -> **pass** |
| `gpu.tonemap` *(early-boot only, `n=7`)* | 0.243 | 0.247 | +0.004 | +1.6% | 0.600 | pass -> pass |
| `gpu.contact-shadows` | 0.215 | **0.069** | **-0.146** | **-67.9%** | 0.600 | pass -> **pass** |
| `gpu.ambient` | 0.102 | **0.083** | **-0.019** | **-18.6%** | 0.600 | pass -> **pass** |
| `gpu.atmosphere-hifi` | 0.050 | 0.048 | -0.002 | -4.0% | 0.500 | pass -> **pass** |
| `gpu.atmo-hifi-apply` | 0.028 | 0.028 | 0.000 | 0.0% | 0.500 | pass -> **pass** |
| `gpu.horizon-skirt` | 0.027 | 0.027 | 0.000 | 0.0% | — | unknown |
| `gpu.shadows` | 0.027 | **0.000** | **-0.027** | **-100.0%** | 1.200 | pass -> **pass** |

---

## 4. Full Per-Pass Scoreboards (`tools/bench/src/scoreboard.ts` Output)

### 4A. `great-noon-walk` (`1920x1080 high`, `apple · metal-3`, `timestamps: yes`, `0` errors)

- **Total `gpu.*` p50:** `6.210 ms` · **Sum p95:** `12.049 ms` · **Frame GPU budget:** `12.0 ms` (-5.790 ms, **pass**)

| Rank | Pass | n | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | Share (%) | Budget (ms) | Delta (ms) | Verdict |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | `gpu.terrain` | 66 | 2.440 | 4.506 | 4.617 | 4.617 | 39.3% | 2.200 | +0.240 | over |
| 2 | `gpu.prepass` | 66 | 1.311 | 2.190 | 2.457 | 2.482 | 21.1% | 0.400 | +0.911 | over |
| 3 | `gpu.water` | 66 | 0.545 | 1.235 | 1.278 | 1.282 | 8.8% | 1.200 | -0.655 | pass |
| 4 | `gpu.resolve` | 66 | 0.484 | 1.124 | 1.222 | 1.222 | 7.8% | 0.600 | -0.116 | pass |
| 5 | `gpu.clouds` | 66 | 0.420 | 0.926 | 0.928 | 0.928 | 6.8% | 1.400 | -0.980 | pass |
| 6 | `gpu.reflections` | 66 | 0.277 | 0.460 | 0.565 | 0.587 | 4.5% | 0.500 | -0.223 | pass |
| 7 | `gpu.tonemap` | 7 | 0.247 | 0.621 | 0.621 | 0.621 | 4.0% | 0.600 | -0.353 | pass |
| 8 | `gpu.post` | 66 | 0.231 | 0.466 | 0.496 | 0.496 | 3.7% | 0.600 | -0.369 | pass |
| 9 | `gpu.ambient` | 66 | 0.083 | 0.142 | 0.145 | 0.145 | 1.3% | 0.600 | -0.517 | pass |
| 10 | `gpu.contact-shadows` | 66 | 0.069 | 0.150 | 0.174 | 0.174 | 1.1% | 0.600 | -0.531 | pass |
| 11 | `gpu.atmosphere-hifi` | 66 | 0.048 | 0.124 | 0.140 | 0.140 | 0.8% | 0.500 | -0.452 | pass |
| 12 | `gpu.atmo-hifi-apply` | 66 | 0.028 | 0.053 | 0.140 | 0.142 | 0.5% | 0.500 | -0.472 | pass |
| 13 | `gpu.horizon-skirt` | 66 | 0.027 | 0.052 | 0.355 | 0.371 | 0.4% | — | — | unknown |
| 14..26 | *(coalesced / `0.000 ms` passes)* | 66 | 0.000 | 0.000 | 0.000 | 0.000 | 0.0% | — | — | pass / unknown |

### 4B. `great-forest-walk` (`1920x1080 -> 1440x810 low`, `apple · metal-3`, `timestamps: yes`, `0` errors)

- **Total `gpu.*` p50:** `3.835 ms` · **Sum p95:** `9.435 ms` · **Frame GPU budget:** `8.0 ms` (-4.165 ms, **pass**)

| Rank | Pass | n | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | Share (%) | Budget (ms) | Delta (ms) | Verdict |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | `gpu.terrain` | 67 | 2.011 | 5.055 | 5.751 | 6.034 | 52.4% | 1.800 | +0.211 | over |
| 2 | `gpu.prepass` | 67 | 0.600 | 1.530 | 1.947 | 1.985 | 15.6% | 0.400 | +0.200 | over |
| 3 | `gpu.resolve` | 67 | 0.399 | 1.213 | 1.213 | 1.213 | 10.4% | 0.700 | -0.301 | pass |
| 4 | `gpu.tonemap` | 7 | 0.240 | 0.240 | 0.240 | 0.240 | 6.3% | 0.700 | -0.460 | pass |
| 5 | `gpu.post` | 67 | 0.201 | 0.493 | 0.493 | 0.493 | 5.2% | 0.700 | -0.499 | pass |
| 6 | `gpu.shadows` | 67 | 0.121 | 0.337 | 0.383 | 0.385 | 3.2% | 0.600 | -0.479 | pass |
| 7 | `gpu.clouds` | 67 | 0.103 | 0.208 | 0.405 | 0.405 | 2.7% | 0.900 | -0.797 | pass |
| 8 | `gpu.atmo-hifi-apply` | 67 | 0.076 | 0.196 | 0.206 | 0.207 | 2.0% | 0.400 | -0.324 | pass |
| 9 | `gpu.atmosphere-hifi` | 67 | 0.029 | 0.057 | 0.088 | 0.088 | 0.8% | 0.400 | -0.371 | pass |
| 10 | `gpu.reflections` | 67 | 0.028 | 0.054 | 0.218 | 0.218 | 0.7% | 0.200 | -0.172 | pass |
| 11 | `gpu.horizon-skirt` | 67 | 0.027 | 0.052 | 0.712 | 0.725 | 0.7% | — | — | unknown |
| 12..26 | *(coalesced / `0.000 ms` passes)* | 67 | 0.000 | 0.000 | 0.000 | 0.000 | 0.0% | — | — | pass / unknown |

### 4C. `ref-high-day` (`1920x1080 high`, `apple · metal-3`, `timestamps: yes`, `0` errors)

- **Total `gpu.*` p50:** `8.550 ms` · **Sum p95:** `11.151 ms` · **Frame GPU budget:** `12.0 ms` (-3.450 ms, **pass**)

| Rank | Pass | n | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | Share (%) | Budget (ms) | Delta (ms) | Verdict |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | `gpu.terrain` | 65 | 3.061 | 4.194 | 4.567 | 4.609 | 35.8% | 2.200 | +0.861 | over |
| 2 | `gpu.prepass` | 65 | 2.087 | 2.476 | 3.351 | 3.396 | 24.4% | 0.400 | +1.687 | over |
| 3 | `gpu.water` | 65 | 1.126 | 1.243 | 1.255 | 1.255 | 13.2% | 1.200 | -0.074 | pass |
| 4 | `gpu.resolve` | 65 | 0.563 | 0.674 | 0.703 | 0.703 | 6.6% | 0.600 | -0.037 | pass |
| 5 | `gpu.clouds` | 65 | 0.551 | 0.627 | 0.711 | 0.711 | 6.4% | 1.400 | -0.849 | pass |
| 6 | `gpu.post` | 65 | 0.278 | 0.345 | 0.409 | 0.409 | 3.3% | 0.600 | -0.322 | pass |
| 7 | `gpu.shadows` | 65 | 0.243 | 0.497 | 0.966 | 0.966 | 2.8% | 1.200 | -0.957 | pass |
| 8 | `gpu.tonemap` | 7 | 0.242 | 0.376 | 0.376 | 0.376 | 2.8% | 0.600 | -0.358 | pass |
| 9 | `gpu.reflections` | 65 | 0.210 | 0.429 | 0.478 | 0.478 | 2.5% | 0.500 | -0.290 | pass |
| 10 | `gpu.ambient` | 65 | 0.100 | 0.125 | 0.140 | 0.140 | 1.2% | 0.600 | -0.500 | pass |
| 11 | `gpu.contact-shadows` | 65 | 0.060 | 0.098 | 0.111 | 0.115 | 0.7% | 0.600 | -0.540 | pass |
| 12 | `gpu.atmosphere-hifi` | 65 | 0.029 | 0.067 | 0.561 | 0.561 | 0.3% | 0.500 | -0.471 | pass |
| 13..26 | *(coalesced / `0.000 ms` passes)* | 65 | 0.000 | 0.000 | 0.000 | 0.000 | 0.0% | — | — | pass / unknown |

### 4D. `macbook-great-bare-high` (`2880x1800 -> 2429x1518 high`, `apple · metal-3`, `timestamps: yes`, `0` errors)

- **Total `gpu.*` p50:** `7.155 ms` · **Sum p95:** `8.122 ms` · **Frame GPU budget:** `12.0 ms` (-4.845 ms, **pass**)

| Rank | Pass | n | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | Share (%) | Budget (ms) | Delta (ms) | Verdict |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | `gpu.terrain` | 65 | 2.390 | 2.672 | 2.672 | 2.672 | 33.4% | 2.200 | +0.190 | over |
| 2 | `gpu.prepass` | 65 | 1.319 | 1.480 | 1.488 | 1.488 | 18.4% | 0.400 | +0.919 | over |
| 3 | `gpu.resolve` | 65 | 0.898 | 0.945 | 1.038 | 1.038 | 12.6% | 0.600 | +0.298 | over |
| 4 | `gpu.water` | 65 | 0.641 | 0.704 | 0.732 | 0.732 | 9.0% | 1.200 | -0.559 | pass |
| 5 | `gpu.post` | 65 | 0.486 | 0.541 | 0.554 | 0.554 | 6.8% | 0.600 | -0.114 | pass |
| 6 | `gpu.clouds` | 65 | 0.421 | 0.495 | 0.565 | 0.570 | 5.9% | 1.400 | -0.979 | pass |
| 7 | `gpu.tonemap` | 7 | 0.420 | 0.564 | 0.564 | 0.564 | 5.9% | 0.600 | -0.180 | pass |
| 8 | `gpu.reflections` | 65 | 0.392 | 0.432 | 0.440 | 0.440 | 5.5% | 0.500 | -0.108 | pass |
| 9 | `gpu.ambient` | 65 | 0.096 | 0.123 | 0.129 | 0.129 | 1.3% | 0.600 | -0.504 | pass |
| 10 | `gpu.atmosphere-hifi` | 65 | 0.038 | 0.062 | 0.076 | 0.076 | 0.5% | 0.500 | -0.462 | pass |
| 11 | `gpu.atmo-hifi-apply` | 65 | 0.027 | 0.052 | 0.140 | 0.147 | 0.4% | 0.500 | -0.473 | pass |
| 12 | `gpu.contact-shadows` | 65 | 0.027 | 0.052 | 0.060 | 0.062 | 0.4% | 0.600 | -0.573 | pass |
| 13..26 | *(coalesced / `0.000 ms` passes)* | 65 | 0.000 | 0.000 | 0.000 | 0.000 | 0.0% | — | — | pass / unknown |

### 4E. `macbook-coastal-high` (`2880x1800 -> 2429x1518 high`, `apple · metal-3`, `timestamps: yes`, `0` errors)

- **Total `gpu.*` p50:** `7.244 ms` · **Sum p95:** `10.333 ms` · **Frame GPU budget:** `12.0 ms` (-4.756 ms, **pass**)

| Rank | Pass | n | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | Share (%) | Budget (ms) | Delta (ms) | Verdict |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | `gpu.terrain` | 65 | 3.067 | 4.035 | 4.335 | 4.389 | 42.3% | 2.200 | +0.867 | over |
| 2 | `gpu.prepass` | 65 | 1.218 | 1.861 | 1.921 | 1.921 | 16.8% | 0.400 | +0.818 | over |
| 3 | `gpu.resolve` | 65 | 0.739 | 0.943 | 1.431 | 1.435 | 10.2% | 0.600 | +0.139 | over |
| 4 | `gpu.water` | 65 | 0.529 | 0.672 | 0.771 | 0.782 | 7.3% | 1.200 | -0.671 | pass |
| 5 | `gpu.post` | 65 | 0.422 | 0.485 | 0.515 | 0.515 | 5.8% | 0.600 | -0.178 | pass |
| 6 | `gpu.tonemap` | 7 | 0.381 | 0.564 | 0.564 | 0.564 | 5.3% | 0.600 | -0.219 | pass |
| 7 | `gpu.clouds` | 65 | 0.282 | 0.412 | 0.437 | 0.437 | 3.9% | 1.400 | -1.118 | pass |
| 8 | `gpu.reflections` | 65 | 0.241 | 0.428 | 0.462 | 0.462 | 3.3% | 0.500 | -0.259 | pass |
| 9 | `gpu.shadows` | 65 | 0.137 | 0.230 | 0.405 | 0.405 | 1.9% | 1.200 | -1.063 | pass |
| 10 | `gpu.ambient` | 65 | 0.109 | 0.305 | 0.484 | 0.486 | 1.5% | 0.600 | -0.491 | pass |
| 11 | `gpu.contact-shadows` | 65 | 0.037 | 0.240 | 0.384 | 0.402 | 0.5% | 0.600 | -0.563 | pass |
| 12 | `gpu.atmosphere-hifi` | 65 | 0.028 | 0.054 | 0.076 | 0.076 | 0.4% | 0.500 | -0.472 | pass |
| 13 | `gpu.atmo-hifi-apply` | 65 | 0.027 | 0.052 | 0.177 | 0.177 | 0.4% | 0.500 | -0.473 | pass |
| 14 | `gpu.hifi-sky` | 65 | 0.027 | 0.052 | 0.972 | 0.993 | 0.4% | 0.600 | -0.573 | pass |
| 15..26 | *(coalesced / `0.000 ms` passes)* | 65 | 0.000 | 0.000 | 0.000 | 0.000 | 0.0% | — | — | pass / unknown |

### 4F. `macbook-into-the-ground-high` (`2880x1800 -> 2429x1518 high`, `apple · metal-3`, `timestamps: yes`, `0` errors)

- **Total `gpu.*` p50:** `8.537 ms` · **Sum p95:** `11.522 ms` · **Frame GPU budget:** `12.0 ms` (-3.463 ms, **pass**)

| Rank | Pass | n | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | Share (%) | Budget (ms) | Delta (ms) | Verdict |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | `gpu.terrain` | 63 | 4.378 | 5.880 | 6.118 | 6.118 | 51.3% | 2.200 | +2.178 | over |
| 2 | `gpu.prepass` | 63 | 1.534 | 2.143 | 2.400 | 2.400 | 18.0% | 0.400 | +1.134 | over |
| 3 | `gpu.resolve` | 63 | 0.636 | 0.847 | 0.895 | 0.895 | 7.4% | 0.600 | +0.036 | over |
| 4 | `gpu.tonemap` | 7 | 0.567 | 0.663 | 0.663 | 0.663 | 6.6% | 0.600 | -0.033 | pass |
| 5 | `gpu.post` | 63 | 0.431 | 0.485 | 0.498 | 0.498 | 5.0% | 0.600 | -0.169 | pass |
| 6 | `gpu.water` | 63 | 0.426 | 0.571 | 0.572 | 0.572 | 5.0% | 1.200 | -0.774 | pass |
| 7 | `gpu.ambient` | 63 | 0.194 | 0.217 | 0.227 | 0.227 | 2.3% | 0.600 | -0.406 | pass |
| 8 | `gpu.reflections` | 63 | 0.104 | 0.133 | 0.173 | 0.173 | 1.2% | 0.500 | -0.396 | pass |
| 9 | `gpu.shadows` | 63 | 0.097 | 0.283 | 0.352 | 0.352 | 1.1% | 1.200 | -1.103 | pass |
| 10 | `gpu.clouds` | 63 | 0.086 | 0.104 | 0.566 | 0.567 | 1.0% | 1.400 | -1.314 | pass |
| 11 | `gpu.contact-shadows` | 63 | 0.030 | 0.092 | 0.129 | 0.129 | 0.4% | 0.600 | -0.570 | pass |
| 12 | `gpu.atmo-hifi-apply` | 63 | 0.027 | 0.052 | 0.192 | 0.194 | 0.3% | 0.500 | -0.473 | pass |
| 13 | `gpu.atmosphere-hifi` | 63 | 0.027 | 0.052 | 0.055 | 0.055 | 0.3% | 0.500 | -0.473 | pass |
| 14..26 | *(coalesced / `0.000 ms` passes)* | 63 | 0.000 | 0.000 | 0.000 | 0.000 | 0.0% | — | — | pass / unknown |

---

## 5. Cross-Scene Bottleneck Analysis & Recommendation on Closing `#736`

### Recommendation: **CLOSE `#736` as Completed**

1. **All 16 Metal 3 `shader-f16` PRs are landed and verified on `origin/main` (`1ee2d4895`)** with **`0` WebGPU/console errors** across all 6 flagship scenes (`9/9` hardware runs).
2. **Every single flagship scene passes its full-frame GPU budget comfortably:**
   - `great-noon-walk` (`1920x1080 high`): **`8.271 ms -> 6.210 ms` (`-24.9%`, `-2.061 ms`)**, `gpu.frame` `p50 = 5.535 ms` (`5.790 ms` under `12.0 ms` hero budget).
   - `great-forest-walk` (`1920x1080 -> 1440x810 low`): **`3.835 ms`** (`4.165 ms` under `8.0 ms` laptop budget).
   - `ref-high-day` (`1920x1080 high`): **`8.550 ms`** (`3.450 ms` under `12.0 ms` hero budget).
   - MacBook Retina `2429x1518 high` (`1.78x` 1080p pixel count): `macbook-great-bare-high` **`7.155 ms`**, `macbook-coastal-high` **`7.244 ms`**, `macbook-into-the-ground-high` **`8.537 ms`** (`3.46–4.85 ms` under `12.0 ms` budget).
3. **Every secondary pass is cleanly under budget at `1080p` and Retina:** `gpu.water`, `gpu.clouds`, `gpu.reflections`, `gpu.post`, `gpu.shadows`, `gpu.ambient`, `gpu.contact-shadows`, `gpu.atmosphere-hifi`, `gpu.atmo-hifi-apply`, and `gpu.hifi-sky` all pass across all 6 flagship scenes (and `gpu.resolve` flipped from `over` to **`pass`** at `1920x1080`: `0.628 -> 0.484 ms`, `-22.9%`).

### Remaining Structural Items (Optional Follow-Up Beyond `#736` Precision Work)

These are architectural geometry/pixel-count budgets rather than remaining `shader-f16` gaps:

1. **`gpu.prepass` (`1.218–2.087 ms` `high`, `0.600 ms` `low` vs `0.400 ms` single-pass cap):** Driven by alpha-tested foliage + `5.2 km` forest impostor + groundcover depth prepass geometry. Reducing prepass triangle/alpha-test volume (e.g., tighter alpha-discard distance or coarse Hi-Z occlusion before foliage prepass) is the single highest-leverage future architectural win.
2. **`gpu.terrain` (`2.390–4.378 ms` `high`, `2.011 ms` `low` vs `2.200 / 1.800 ms`):** Note that `gpu.terrain` is a **coalesced TBDR color render pass** containing terrain + trees + groundcover (`gpu.trees = 0.000 ms`, `gpu.groundcover = 0.000 ms`), so it is compared against a single-pass `2.200 ms` bar rather than their combined budget. The steepest spike (`4.378 ms` on `macbook-into-the-ground-high` at `2429x1518`) comes from steep procedural cliff strata + dense forest overdraw.
3. **`gpu.resolve` at MacBook Retina `2429x1518` (`0.636–0.898 ms` vs `0.600 ms`):** Passes cleanly at `1920x1080` (`0.484–0.563 ms`), scaling linearly with `2429x1518` pixel count (`1.78x` 1080p).
