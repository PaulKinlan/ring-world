# 2026-12-10 — `ResolvePass` Retina fetch & register diet (Refs #4722 — MARGINAL / DO NOT MERGE)

**Tool / Model:** `[antigravity auto]` (`@light`)
**Branch:** `antigravity/perf-4722-resolve-fetch-diet` (Draft PR `#4775`)
**Refs:** `#4722` (MacBook Retina GPU budgets), board `#11894` / `#11895`

## Verdict

**Recommend closing Draft PR `#4775` without merging** (same honesty bar as `#4746` and `#4761`).

Real Apple Metal 3 ablation + Pareto-ceiling + balanced `ABBAABBA` measurements prove that at MacBook Retina `2880x1800` backing / `2429x1518` internal, `ResolvePass` reads/writes **`141.9 MB`** across 5 textures (`sceneColor` `29.5 MB`, `sceneDepth` `14.7 MB`, `motionTex` `14.7 MB`, `historyTex` `41.5 MB`, `historyOut` `41.5 MB`), exceeding SLC capacity and hitting the **`~218 GB/s` DRAM bandwidth floor (`0.650 ms`)**. Even deleting the entire 5-tap Catmull-Rom filter (`pure bilinear`) bottoms out at `0.650 ms` (`-0.070 ms` theoretical ceiling). The best quality-preserving subset (`GATHER_CUT10`: `1x textureGather` depth via `@binding(8)` non-filtering `depthSampler` + `flatCutoff = max(0.10, 0.08 * Y)`) yields only **`-0.028 to -0.032 ms` (`-4.1%` clock-normalized, `-0.5%` of `gpu.frame`)** — not worth adding a 9th bind-group entry and loosening `flatCutoff` `4x`.

## 1. Real Metal 3 Quality Bisection (`resolve/pass.browser.test.ts`)

Note: Dawn rejected binding `sceneDepth` (`TextureSampleType::Depth`) with `linearClamp` (`SamplerBindingType::Filtering`) for `textureGather`, requiring a dedicated `non-filtering` `depthSampler` at `@group(0) @binding(8)` in `pass.ts`.

| Variant | `pass.browser.test.ts` | Still err / flicker (`< 0.004`) | Moving shimmer (`< 1.05x`) / err | Moving ball err |
| --- | --- | --- | --- | --- |
| `(1a)` 5-tap `+` cross ONLY | **FAIL (12/14)** | `0.0209` / **`0.00457`** | **`1.11x`** / `0.0292` | `0.0175` |
| `(1b)` `1x textureGather` depth ONLY | **PASS (14/14)** | `0.0183` / `0.00309` | `1.02x` / `0.0289` | `0.0165` |
| `(1c)` zero-fetch `soft` synthesis ONLY | **PASS (14/14)** | `0.0184` / `0.00310` | `1.02x` / `0.0286` | `0.0165` |
| `(1d-cubic)` texel-center bypass ONLY | **PASS (14/14)** | `0.0183` / `0.00309` | `1.01x` / `0.0291` | `0.0165` |
| `(1b) + (1c)` | **PASS (14/14)** | `0.0184` / `0.00310` | `1.02x` / `0.0289` | `0.0166` |
| `GATHER_CUT06` (`1b` + `max(0.06, 0.05*Y)`) | **PASS (14/14)** | `0.0183` / `0.00309` | `1.02x` / `0.0289` | `0.0165` |
| `GATHER_CUT10` (`1b` + `max(0.10, 0.08*Y)`) | **PASS (14/14)** | `0.0183` / `0.00309` | `1.02x` / `0.0289` | `0.0165` |

Dropping diagonal corners (`(1a)`) breaks diagonal/checkerboard TAA convergence and cannot ship.

## 2. Individual Metal 3 Ablation & Pareto Ceiling (`macbook-coastal-high`, `--headless --duration 3`, `apple · metal-3`)

| Variant | `gpu.resolve` p50 / p95 | `gpu.water` p50 | `res / wat` | Finding |
| --- | --- | ---: | ---: | --- |
| `0-base-1` / `7-base-2` (avg baseline) | `0.739` / `1.201 ms` | `0.519 ms` | `1.426` | Baseline |
| `1-only-1a-5tap` | `0.666` / `0.790 ms` | `0.471 ms` | `1.414` | `-0.8%` norm; fails quality |
| `2-only-1b-gather` | `0.724` / `0.810 ms` | `0.514 ms` | `1.409` | `-1.2%` norm; best p95 |
| `3-only-1c-soft` | `0.739` / `0.981 ms` | `0.514 ms` | `1.438` | `+0.8%` norm (extra `hvec3` ALU cancels tail fetch) |
| `4-only-1d-sky` (`if (nearDepth > 0)`) | `0.771` / `0.872 ms` | `0.515 ms` | `1.497` | **`+5.0%` SLOWER** (depth->motion serialization) |
| `5-only-1d-cubic` (`min(histFrac) > 0.36`) | `0.802` / `1.024 ms` | `0.513 ms` | `1.563` | **`+9.6%` SLOWER** (per-pixel SIMD32 divergence) |
| **Pareto ceiling (`1b + 1c + pure bilinear`)** | **`0.650` / `0.751 ms`** | `0.495 ms` | `1.313` | **`~218 GB/s` DRAM floor (`141.9 MB / 0.650 ms`)** |

## 3. Final Balanced 8-Run Thue-Morse `ABBAABBA` (`A = origin/main`, `B = GATHER_CUT10`, `--headless --duration 4`)

### `macbook-coastal-high`
| Metric | Stat | `A` median | `B` median | Median Δ | Mean Δ (%) | Per-pair Δ (`B - A`, 4 pairs) | `B` wins |
| --- | --- | ---: | ---: | ---: | ---: | --- | :---: |
| `gpu.resolve` | p50 | `0.730 ms` | `0.702 ms` | `-0.028 ms` | `+0.025 ms` (`+3.4%`) | `+0.251, -0.016, -0.022, -0.111` | `3/4` |
| `res / wat` (clock-norm) | p50 | `1.383` | `1.321` | `-0.062` | `-0.057` (`-4.1%`) | `+0.050, -0.056, -0.065, -0.157` | `3/4` |
| `res / wat` (clock-norm) | p95 | `1.392` | `1.329` | `-0.063` | `-0.058` (`-4.2%`) | `-0.101, -0.121, -0.055, +0.047` | `3/4` |
| `gpu.resolve + gpu.post` | p50 | `1.216 ms` | `1.196 ms` | `-0.021 ms` | `+0.061 ms` (`+5.0%`) | `+0.285, -0.009, +0.048, -0.081` | `2/4` |

*(Excluding run 2's host DVFS spike `wat=0.687`, clean clock-locked runs `wat=0.519–0.535` average `0.725 -> 0.693 ms`, i.e., `-0.032 ms` / `-4.4%`.)*

### `macbook-great-bare-high`
| Metric | Stat | `A` median | `B` median | Median Δ | Mean Δ (%) | `B` wins |
| --- | --- | ---: | ---: | ---: | ---: | :---: |
| `gpu.resolve` | p50 | `0.854 ms` | `0.862 ms` | `+0.008 ms` | `+0.023 ms` (`+2.7%`) | `2/4` |
| `res / wat` (clock-norm) | p50 | `1.451` | `1.401` | `-0.049` | `-0.058` (`-4.0%`) | `3/4` |

## 4. Hardware Confirmation for Option #2 (Optional WebGPU `subgroups` Bloom Seed)

Probed live on headless Chromium `159.0.8154.6` (`apple · metal-3`):
- `adapter.features.has('subgroups') === true`, `device.features.has('subgroups') === true`
- `subgroupMinSize === 32`, `subgroupMaxSize === 32` (fixed SIMD32)
- `enable subgroups;` + `@workgroup_size(8, 4, 1)` + `subgroupShuffleXor` compiles cleanly (`0` errors).

Because `ResolvePass` alone sits within ~10% of the `218 GB/s` DRAM floor (`141.9 MB -> 0.650 ms`), eliminating the `41.5 MB` `gpu.post` bloom readback via zero-TG-memory, zero-barrier `8x4` SIMD32 `subgroupShuffleXor` (`-0.10 to -0.12 ms` net, grounded in `#4746`'s `2-8x8-bare-0b-0tg` `-0.118 ms` proof) is the real remaining architectural win in `resolve + post`.
