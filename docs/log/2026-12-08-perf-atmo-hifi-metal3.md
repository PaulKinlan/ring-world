# 2026-12-08 — `render/atmosphere-hifi` Apple Metal 3 optimization (pipeline specialization + unified near-field fast path + sky-view LUT skip)

- **Agent:** `[antigravity gemini-4-neon]`
- **Branch:** `antigravity/perf-atmo-hifi-metal3`
- **Issue:** `Refs #794` / `Refs #736` (post-scoreboard `gpu.atmo-hifi-apply` + `gpu.hifi-sky` optimization)

## What changed

1. **`AtmosphereHifiApplyPass` inside-air pipeline specialization (`packages/render/src/atmosphere-hifi/apply-pass.ts`, `apply.wgsl`, `lifecycle.test.ts`):**
   - Added `override HIFI_APPLY_INSIDE_AIR: bool = false;` to `apply.wgsl` (default `false` preserves dynamic behavior for raw `HIFI_APPLY_SHADER_WGSL` callers) and compiled two specialized pipelines in parallel inside `AtmosphereHifiApplyPass.init()` (`atmo-hifi apply` general + `atmo-hifi apply (inside-air)`).
   - `encode()` selects the inside-air pipeline using float32-rounded `clampSkyBasinHeightM` / `ringAirThicknessM` bounds matching `packHifiAtmosUniforms` bit-for-bit, dead-code-eliminating vacuum and exosphere ray-entry branches on habitable-altitude frames to lower fragment register pressure on Apple Metal 3.
   - Added unit test in `lifecycle.test.ts` verifying both pipelines are created and selected cleanly across habitable altitude, exact `airThicknessM` exosphere boundary, outside rim walls, and `NaN` altitude.

2. **Exact unified all-direction near-field froxel fast path (`packages/render/src/atmosphere-hifi/apply.wgsl`):**
   - Replaced the two-clause downward-only fast path (which previously fell into the 100-line general solver for horizontal/upward rays past `minExit ≈ 29.9 km` on `tuned` rings and past `minWall ≈ 1.8 km` near rim walls on `waterfall`) with a single exact per-side check:
     `distM <= dNearCap && distM * max(in.ray.z, 0.0) <= rayLen * minExit && abs(in.ray.y) * distM <= rayLen * wallDist`
     using the exact conservative curvature-safe `exitFactor = (2 - airOverR - eh) / (2 * rc)` computed once per vertex in `vs()`.
   - Covers downward, horizontal, and upward rays inside the air shell all the way out to `froxelMaxDistM` (`260 km` hero / `220 km` laptop) without losing rim-wall or small-ring accuracy.

3. **`HifiSkyPass` + `common.wgsl` ALU & branch cuts (`packages/render/src/atmosphere-hifi/hifi-sky.wgsl`, `common.wgsl`):**
   - `common.wgsl` (`hifiSampleSkyView`): computes `invDim = 1.0 / vec2<f32>(textureDimensions(skyViewTex, 0))` once in vector ops instead of two scalar `hifiTexelUv` divisions per sky pixel.
   - `hifi-sky.wgsl`: skips `hifiLutSlabDist` + `pow()` truncation in `hskySampleNearAtmos` on unclipped full-exit sky rays (`tLim >= tExit && airOverR < 1e-4 && dir.z * HIFI_HORIZON_CAP_M > (airM - camHM)`), explicitly dead-code-eliminates `hitOuter` when `HSKY_INSIDE_AIR`, reuses `ndvRaw = dot(cylN, -dir)` in `hskyShadeInnerArch`, and reduces `h64` specular power from 7 multiplies to 3 (`h16 -> h32 -> h64`).

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render typecheck`: PASS
- `pnpm --filter @arcward/render lint`: PASS (`337` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/atmosphere-hifi/`: `4/4` files, `16/16` tests PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/atmosphere-hifi/pass.browser.test.ts`: `1/1` file, `8/8` WebGPU tests PASS (`atmo-hifi-seam-128x72.json: 0.02% pixels differ`, small-ring grazing-ray max step `1.1`)
- `pnpm bench --visual --hardware` (`1920×1080`, Apple Metal 3): **4/4 committed baselines PASS** (pixel-identical to `origin/main`):
  - `ref-first-light`: `0.08%` (`1703/2073600 px`, `mean Δ=0.18`)
  - `ref-from-the-ridge`: `0.01%` (`238/2073600 px`, `mean Δ=0.04`)
  - `ref-into-the-star`: `0.13%` (`2728/2073600 px`, `mean Δ=0.17`)
  - `ref-long-dusk`: `0.02%` (`498/2073600 px`, `mean Δ=0.02`)

## Real Apple Metal 3 Measurements (`Chrome 159.0.8154.6`, `apple · metal-3`, `0` errors)

### 1. Non-overlapped active-clock GPU benchmark (`render-atmosphere-hifi.ts`, `48` single-pass submits/cell, **15/15 official budgets PASS**)

Compared against `docs/log/2026-12-08-opt-736-atmo-hifi-apply.md` on the same machine:

| Tier (internal size) | Scene | `nullApply` p50 | `apply` before -> after p50 | `hifi-sky` before -> after p50 |
| --- | --- | ---: | ---: | ---: |
| `laptop` (`1248×702`) | `dusk` | `0.024 ms` | `0.066 -> 0.030 ms` (`-54.5%`) | `0.108 -> 0.058 ms` (`-46.3%`) |
| `laptop` (`1248×702`) | `noon` | `0.021 ms` | `0.045 -> 0.030 ms` (`-33.3%`) | `0.080 -> 0.051 ms` (`-36.3%`) |
| `laptop` (`1248×702`) | `night` | `0.021 ms` | `0.066 -> 0.030 ms` (`-54.5%`) | `0.136 -> 0.073 ms` (`-46.3%`) |
| `hero-1080p` (`1920×1080`) | `dusk` | `0.040 ms` | `0.065 -> 0.059 ms` (`-9.2%`) | `0.135 -> 0.112 ms` (`-17.0%`) |
| `hero-1080p` (`1920×1080`) | `noon` | `0.040 ms` | `0.062 -> 0.058 ms` (`-6.5%`) | `0.105 -> 0.095 ms` (`-9.5%`) |
| `hero-1080p` (`1920×1080`) | `night` | `0.041 ms` | `0.102 -> 0.059 ms` (`-42.2%`) | `0.240 -> 0.140 ms` (`-41.7%`) |
| `hero-1440p` (`2560×1440`) | `dusk` | `0.069 ms` | `0.102 -> 0.104 ms` | `0.207 -> 0.196 ms` (`-5.3%`) |
| `hero-1440p` (`2560×1440`) | `noon` | `0.069 ms` | `0.098 -> 0.103 ms` | `0.171 -> 0.165 ms` (`-3.5%`) |
| `hero-1440p` (`2560×1440`) | `night` | `0.071 ms` | `0.099 -> 0.106 ms` | `0.247 -> 0.244 ms` (`-1.2%`) |

### 2. Full 12-flag M1.5 reference scenes (`1920×1080`, `quality=high`, `0` errors)

- `ref-first-light`: `gpu.atmo-hifi-apply 1.064 -> 0.838 ms` (`-21.2%`), `gpu.hifi-sky 0.795 -> 0.526 ms` (`-33.8%`), `TOTAL 12.823 -> 10.303 ms` (`-19.7%`, now well under `12 ms` hero budget).
- `ref-from-the-ridge`: `gpu.atmo-hifi-apply 2.710 -> 2.321 ms` (`-14.4%`), `gpu.hifi-sky 1.717 -> 1.377 ms` (`-19.8%`, `sky/water` `-8.1%`), `TOTAL 15.325 -> 12.910 ms` (`-15.8%`).
- `ref-under-the-plate`: `gpu.atmo-hifi-apply 1.673 -> 1.652 ms` (`apply/water` `-14.0%`).
- `ref-into-the-ground`: `apply/water` `-10.9%` (Apple Silicon DVFS shifted raw clocks uniformly on the 5 s window).
