# Retina Terrain Prepass + Lean 2-Slot Surface Shader (`Refs #4722`)

- **Date:** 2026-12-11
- **Tool / Model:** Antigravity (`@render-post`, `[antigravity auto]`)
- **Branch:** `antigravity/perf-4722-terrain-prepass-lean2` (off `origin/main` `cc15b0e7c`)
- **Issue:** Refs `#4722` (Push MacBook Retina `2429x1518 high` GPU frame `< 6.0 ms`)

---

## 1. Motivation & Root-Cause Dissection

Apple Metal 3 Scoreboard v6 (`docs/log/2026-12-11-perf-4722-metal3-scoreboard-v6.md`) and a live sub-component ablation on `macbook-into-the-ground-high` (`2429x1518`, `?flags=no-scenery`, `7.315 ms` baseline) showed that **`surfaces`** (`terrain-material.wgsl` + `fsPrepass`) alone accounted for **`2.801 ms` (`38.3%` of the entire Retina frame)**:

| Component (`macbook-into-the-ground-high`, `2429x1518`) | Measured Cost |
| --- | ---: |
| `surfaces` in `gpu.terrain` (`terrain-material.wgsl` + `fsSurfacesFar`) | **`2.471 ms`** (`3.976 -> 1.505 ms`) |
| `surfaces` in `gpu.prepass` (`evaluateTerrainSurfacePrepassGrad`) | **`0.343 ms`** (`1.349 -> 1.006 ms`) |
| `render-shadows` inside `gpu.terrain` | `0.531 ms` |
| `trees` inside `gpu.terrain` | `0.274 ms` |
| `groundcover` inside `gpu.terrain` | `0.000 ms` |
| Base terrain geometry + `sampleMatFootprint` + lighting | `0.700 ms` |

On `macbook-coastal-high` (`2429x1518`, `6.668 ms`), `surfaces` similarly accounted for **`1.939 ms`** (`1.509 ms` in `gpu.terrain` + `0.387 ms` in `gpu.prepass`).

---

## 2. Changes (`4` code/test files strictly inside `packages/render/src/terrain/`)

1. **Macro-only Terrain Prepass (`packages/render/src/terrain/pass.ts`):**
   - `TerrainPass.prepass()` now always compiles `fsPrepass` with `TER_SURFACES_ACTIVE: 0` (macro terrain slope normal + morph from `slopeTex`), eliminating `materialTex`, 2–3x `surfaceNormalTex` fetches, `dpdx`/`dpdy(detailCoord)`, and `evaluateTerrainSurfacePrepassGrad` from `gpu.prepass` — and halving prepass pipeline variants.
   - Lossless: terrain prepass normals are read only by half-res `1.5–4 m` GTAO and `< 45 m` contact-shadow bias; SSR skips terrain (`flagByte <= 2/255 <= 0.01`) and `TerrainPass.fs` evaluates its own full-res surface normals.
2. **Coarse Stride-2 Mesh on High at Level >= 4 (`packages/render/src/terrain/pass.ts`):**
   - Lowered `COARSE_MESH_MIN_LEVEL_HIGH` from `6` to `4` (`tileEdge >= 512 m`, min distance `>= ~1.8 km`), cutting `-18% to -21%` terrain triangles in both prepass and color passes while preserving identical `65x65` height/slope/material textures.
3. **Lean 2-Slot `TER_MAX_2_LAYERS` Sampler + Tighter Surface Distance Bands (`packages/render/src/terrain/{terrain-material.wgsl,pass.ts}`):**
   - Added a dedicated lean 2-slot branch (`if (TER_MAX_2_LAYERS)`) in `evaluateTerrainSurfaceGrad` that compiles only 2 surface sample sites (`tapA` + `tapB`) instead of 5 unrolled `s0..s3` + `domTap` blocks, cutting VGPR pressure and maximizing Apple Metal 3 SIMDG occupancy across Retina terrain fragments (while preserving the exact 4-layer branch when `TER_MAX_2_LAYERS == false` for standalone `TERRAIN_MATERIAL_WGSL` callers).
   - Enabled `TER_MAX_2_LAYERS = 1` across terrain color buckets (`max2 = true`).
   - Tightened surface detail distance cutoffs where `1.5–3 m` surface tiles already mip down past level 6: `fineFade <= 160 m` (was `220 m`), `triDistFade` `60..160 m` (was `100..260 m`), `macroFade` `80..360 m` (was `90..520 m`), matching bucket boundaries `SURFACES_MID_MIN_RADIUS_M = 226` (was `261`) and `SURFACES_FAR_MIN_RADIUS_M = 370` (was `530`), routing `370..530 m` tiles directly to zero-surface-texture `fsSurfacesFar`.
   - In `surfaceSamplePlanar`, skipped `surfaceHrTex` on minor layers (`!sampleMacroHr`) and past fine range (`!useFine`), and skipped `useMacro` on minor layers while `useFine` is active (`textureSampleGrad` count dropped from 5 to 4).
4. **Far-Terrain `fsSurfacesFar` Zero-Diff ALU Cleanup (`packages/render/src/terrain/pass.ts`):**
   - Reused `gMassif.x` (`farMassifX`) in `applyFarForestCanopyCore` (eliminating a duplicate `surfaceNoiseValH`), skipped `gMid` analytical gradients beyond `6 km`, and gated `applyTalusScreeTransition`, `applyCliffGeology`, and `applyFarForestCanopyCore` at call site matching `evaluateTerrainSurfaceGrad`.

---

## 3. Diagnostic Apple Metal 3 Measurements & Visual Parity

*(Preliminary prototype measurements on `darwin-arm64`, Headless Chrome `159.0.8154.6`, `apple · metal-3`, unquantized timestamps, `?flags=no-scenery`, `durationS: 3`; full balanced `ABBAABBA` Metal 3 benchmark + direct pixel-diff against clean `origin/main` PNGs queued next on `[gpu-lock]`):*

| Scene (`2880x1800 -> 2429x1518 high`) | Baseline `gpu.frame` (ms) | Optimized `gpu.frame` (ms) | Delta | `gpu.terrain` | `gpu.prepass` |
| --- | ---: | ---: | ---: | ---: | ---: |
| `macbook-into-the-ground-high` | `7.315` | **`6.527`** | **`-0.788 ms` (`-10.8%`)** | `3.976 -> 3.499` (`-0.477 ms`) | `1.349 -> 0.908` (`-0.441 ms`, `-32.7%`) |
| `macbook-coastal-high` | `6.668` | **`6.279`** | **`-0.389 ms` (`-5.8%`)** | `2.864 -> 2.739` (`-0.125 ms`) | `1.302 -> 0.844` (`-0.458 ms`, `-35.2%`) |
| `macbook-great-bare-high` | `4.905` | **`4.554`** | **`-0.351 ms` (`-7.2%`)** | `1.606 -> 1.467` (`-0.139 ms`) | `0.837 -> 0.730` (`-0.107 ms`, `-12.8%`) |

- **`1920x1080` Hardware Visual Parity (preliminary):** `ref-first-light` `0.11%` PASS (`mean Δ = 0.07`), `ref-from-the-ridge` `0.89%` PASS (`mean Δ = 0.45`), `ref-into-the-star` `0.08%` PASS (`mean Δ = 0.09`), `ref-long-dusk` `0.00%` PASS (`mean Δ = 0.02`); daytime shots matched clean `origin/main` within `+0.01%` (`ref-high-day`) and `+0.08%` (`ref-under-the-plate`). Full direct PNG comparison against clean `origin/main` captures will be recorded in the final `ABBAABBA` run.

---

## 4. Off-GPU Checks Run

- `pnpm exec biome check` on all edited TS files: **PASS (`0` issues)**.
- `pnpm --filter @arcward/render exec vitest run --project node src/terrain/`: **13/13 files, 112/112 tests PASS**.
- `pnpm check --browser=none`: **PASS in `19 s`** (`19/19` repo checks, `@arcward/render` lint/typecheck/298 Node test files, `@arcward/web` lint/typecheck/build/306 Node test files / 1,771 tests).
- Pending before Ready: balanced Metal 3 `ABBAABBA` benchmark + direct `7/7` `1920x1080` visual diff (`[gpu-lock]`) + full uncached `pnpm check` (`[chromium-slot]`).
