# 2026-12-12 — Auto-Research GPU Hill-Climbing Iteration #1 (`#5376`, `#4722`)

**Author:** `antigravity` (`render-terrain`)  
**Branch:** `antigravity/perf-5376-gpu-hillclimb-iter-1`  
**Owner scope:** `packages/render/src/terrain/**` (`gpu.terrain` fragment shader & pipeline specialization)  
**Hardware:** Apple Metal 3 (`1440x900 @ DPR 2` `2880x1800`, settled dynres `2429x1518`, unquantized Dawn GPU timestamps)

---

## 1. Objective & Design 64 Protocol

Per [docs/design/64-perf-dashboard-and-hill-climbing.md](../design/64-perf-dashboard-and-hill-climbing.md) and `#5376`, this iteration targets Metal 3 `gpu.terrain` (`3.439–3.947 ms` on `macbook-coastal-high` / `macbook-into-the-ground-high` at `2429x1518`, ~`50%` of the GPU frame) using interleaved **`ABBAABBA`** paired runs against `origin/main` (`fd8fb8758`), evaluated via `evaluateHillClimbGate` with both raw medians/IQR and **`gpu.resolve` DVFS-clock normalization**, plus `17/17` `@arcward/tool-bench` Metal 3 visual parity.

---

## 2. Kept Optimizations (`H3 + H4 + H5`)

| Scene (`2429x1518`) | Metric | `origin/main` (`fd8fb8758`) | Final (`H3+H4+H5`) | Raw Delta | DVFS-Norm (`gpu.terrain / gpu.resolve`) | IQR Overlap | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `macbook-into-the-ground-high` | `gpu.terrain` | `3.947 ms` `[3.625, 4.189]` | **`3.042 ms`** `[2.995, 3.078]` | **`-22.95%`** | `5.189 -> 4.699` (**`-9.45%`**) | Zero (`Q3 < Q1`) | **`KEEP`** |
| `macbook-into-the-ground-high` | `gpu.frame` | `7.147 ms` | **`5.877 ms`** | **`-17.78%`** | — | — | — |
| `macbook-coastal-high` | `gpu.terrain` | `3.439 ms` `[3.115, 3.669]` | **`2.907 ms`** `[2.886, 3.060]` | **`-15.48%`** | `3.909 -> 3.777` (**`-3.39%`**) | Zero (`Q3 < Q1`) | **`KEEP`** |
| `macbook-coastal-high` | `gpu.frame` | `7.271 ms` | **`6.386 ms`** | **`-12.17%`** | — | — | — |

### `H3` — `TER_HAS_RIM_FACE` Pipeline Specialization (`KEEP`)
- **Problem:** `evalTerrainRimFace` (~110 lines, 3 `periodicNoiseGrad` calls, 20+ locals) + `rimFwS`/`rimFwH` `fwidth` derivatives were compiled into every `fs`, `fsSurfacesFar`, and `fsM1` pipeline even when interior tiles had `rimState.x == 0`, inflating Metal 3 VGPR register footprint across all terrain fragments.
- **Change (`terrain.wgsl`, `spec-constants.ts`, `pass.ts`):** Added `TILE_BAND_FLAG_RIM_EDGE` (`1 << 7`) checked in exact float64 `duCam0`/`duCam1` vs `±widthM/2 - cam.u` during bucket partitioning, and `override TER_HAS_RIM_FACE: bool = true;` guarding `fwidth`, `evalTerrainRimFace`, and `isRimFrag` (`TER_HAS_RIM_FACE = 0` on all interior buckets).
- **Isolated `ABBAABBA` (`H3` alone vs `origin/main`):**
  - `macbook-coastal-high`: raw `3.256 -> 3.264 ms` (`+0.21%`), DVFS-norm `3.895 -> 3.673` (**`-5.69%`**, `nonOverlap=true`, `KEEP`)
  - `macbook-into-the-ground-high`: raw `3.466 -> 3.175 ms` (`-8.38%`), DVFS-norm `5.037 -> 4.841` (**`-3.88%`**, `nonOverlap=true`, `KEEP`), `gpu.frame` `6.413 -> 6.008 ms` (`-6.31%`)

### `H4` — `TER_HAS_FAR_OCEAN_REFL` + Isolated `TER_HAS_NEAR_SHADOW` (`KEEP`)
- **Change (`terrain.wgsl`, `spec-constants.ts`, `pass.ts`):**
  1. `TER_HAS_FAR_OCEAN_REFL`: disabled (`0`) on all near/ring/mid `fs` buckets (`< 374 m`, where `distM > 2000.0` ocean sky reflection is impossible), dead-code-eliminating `reflect`/`exp2`/`log2`/horizon reflection from all 6 `fs` pipelines while staying `1` on `fsSurfacesFar` and `fsM1`.
  2. `TER_HAS_NEAR_SHADOW`: re-tested cleanly without `H1`'s divergent branch — enabled (`1`) on `BUCKET_PRE_NEAR_*` (`< 164 m`) and `0` on `BUCKET_RING_NEAR_*` / `BUCKET_MID_*` (`>= 164 m`), routing mid-field pixels cleanly to `shadowAtFar` (safely beyond `45 m` contact shadows & cascade 0).
- **Cumulative `ABBAABBA` (`H3+H4` vs `origin/main`):**
  - `macbook-into-the-ground-high`: raw `4.169 -> 3.628 ms` (`-12.98%`), DVFS-norm `5.327 -> 4.948` (**`-7.11%`**, `nonOverlap=true`, `KEEP`), `gpu.frame` `7.589 -> 6.822 ms` (`-10.11%`)
  - `macbook-coastal-high`: raw `3.406 -> 3.067 ms` (`-9.97%`), DVFS-norm `3.907 -> 3.835` (`-1.84%`, `nonOverlap=false`), `gpu.frame` `7.270 -> 6.585 ms` (`-9.42%`)

### `H5` — `TER_HAS_MAT_FOOTPRINT = 0` on `fsSurfacesFar` (`>= 374 m`) (`KEEP`)
- **Problem:** `fsSurfacesFar` (`d >= 374 m`) still compiled `dpdx(matUv)`, `dpdy(matUv)`, and 5-tap `sampleMatFootprint` alongside full analytical `evaluateTerrainSurfaceFar`.
- **Change (`terrain.wgsl`, `spec-constants.ts`):** Added `override TER_HAS_MAT_FOOTPRINT: bool = true;`, set `0` in `buildSurfFarSpecConstants` (1-tap hardware bilinear `materialTex` + zero `dpdx/dpdy` on `fsSurfacesFar`), while preserving `1` on `fs` (`< 374 m`) and `fsM1`.
- **Cumulative `ABBAABBA` (`H3+H4+H5` vs `origin/main`):** **`-22.95%` raw / `-9.45%` DVFS-norm** (`into-the-ground-high`) and **`-15.48%` raw / `-3.39%` DVFS-norm** (`coastal-high`), both **`nonOverlap=true` (`KEEP`)**, with **`17/17` visual parity PASS** (`ref-first-light 0.00%`, `ref-from-the-ridge 0.00%`, `ref-into-the-ground 0.38%`, `ref-high-day 0.42%`, `ref-into-the-star 0.00%`, `ref-long-dusk 0.01%`, `ref-under-the-plate 2.16%`).

---

## 3. Reverted Dead-End Hypotheses (Logged per Design 64)

| Hypothesis | What Was Tried | Measured Outcome | Decision |
| --- | --- | --- | --- |
| `H1 + H2` | Single-layer `if (bB <= 1e-5)` short-circuit in `terrain-material.wgsl` + `TER_HAS_NEAR_SHADOW` | `coastal-low-fixed`: `2.780 -> 3.117 ms` (`+12.08%`, `revert-regression`); `coastal-high-fixed`: DVFS-norm `-0.58%` (`revert-neutral`); `into-the-ground-fixed`: DVFS-norm `+1.45%` (`revert-neutral`). Dynamic `bB <= 1e-5` branch hurt SIMDG coherence on mixed terrain. | **`REVERT`** |
| `H6` | `TER_HAS_MAT_FOOTPRINT = 0` on near/ring/mid `fs` (`< 374 m`) too | `visual.test.ts` passed (`17/17`), but close coastline `ref-high-day` pixel diff doubled (`0.42% -> 0.89%`). Kept 5-tap shoreline AA intact on `< 374 m` `fs`. | **`REVERT`** |

---

## 4. Verification Summary

- `packages/render/src/terrain/pass.ts` LOC: `3810` (`<= 3883` cap).
- `@arcward/tool-bench:test:browser` (`visual.test.ts`): **17/17 PASS** on Metal 3 (`H3+H4+H5`).
- `@arcward/render` terrain Node + `pipeline-constants.test.ts` + Metal 3 browser tests & full `ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`: recorded below upon final run.
