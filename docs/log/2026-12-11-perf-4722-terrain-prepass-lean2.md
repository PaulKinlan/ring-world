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

## 3. Balanced Apple Metal 3 `ABBAABBA` Measurements & Visual Parity

Measured on `darwin-arm64`, Headless Chrome for Testing (`channel: 'chromium'`, `apple · metal-3`, `isSoftwareAdapter: false`, unquantized timestamps `--enable-dawn-features=disable_timestamp_query_quantization`, `0` errors across all 24 runs). Two isolated prebundled Vite builds (`A = origin/main @ 8c824ff1a`, `B = PR #5026 @ f07b0ffb5`) were warmed up (discarded) and alternated in strict balanced `ABBAABBA` order (`4` paired rounds, `durationS: 3`, `?flags=no-scenery,no-app-sector-link-landing,no-first-light` so all GPU timer segments stay unclipped under `MAX_SEGMENTS = 64` on `origin/main`):

| Scene (`2880x1800 -> 2429x1518 high`) | Baseline A `gpu.frame` (med ms) | Branch B `gpu.frame` (med ms) | Delta (`pairedMed`, pair range) | `gpu.terrain` (A -> B) | `gpu.prepass` (A -> B) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `macbook-into-the-ground-high` | `7.386` | **`6.311`** | **`-1.075 ms` (`-14.6%`)** (`-1.053 ms`, `-1.003..-1.186 ms`) | `3.997 -> 3.401` (**`-0.595 ms`**, `-14.9%`) | `1.344 -> 0.911` (**`-0.433 ms`**, `-32.3%`) |
| `macbook-coastal-high` | `6.588` | **`6.088`** | **`-0.499 ms` (`-7.6%`)** (`-0.495 ms`, `-0.398..-0.574 ms`) | `2.806 -> 2.655` (**`-0.151 ms`**, `-5.4%`) | `1.046 -> 0.846` (**`-0.200 ms`**, `-19.1%`) |
| `macbook-great-bare-high` | `4.872` | **`4.714`** | **`-0.158 ms` (`-3.2%`)** (`-0.145 ms`, `-0.033..-0.264 ms`) | `1.578 -> 1.484` (**`-0.094 ms`**, `-5.9%`) | `0.847 -> 0.788` (**`-0.059 ms`**, `-7.0%`) |

Tail passes remained flat within noise (`macbook-into-the-ground-high`: `gpu.resolve` `0.720 -> 0.720 ms` [`-0.000 ms`], `gpu.post` `0.318 -> 0.316 ms` [`-0.002 ms`]). Every single B run beat every single A run on both `macbook-into-the-ground-high` (`6.287..6.393 ms` vs `7.322..7.502 ms`) and `macbook-coastal-high` (`5.968..6.202 ms` vs `6.463..6.672 ms`).

### `7/7` Hardware Visual Parity (`1920x1080`, `apple · metal-3`, `0` errors)

All 7 reference views pass well under the `2.5%` (`channelThreshold = 16`) visual gate:

- **Committed hardware baselines (`pnpm bench --visual --hardware`):**
  - `ref-first-light`: **PASS `0.11%`** (`2,325 / 2,073,600` px, `mean Δ = 0.07`)
  - `ref-from-the-ridge`: **PASS `0.89%`** (`18,419 / 2,073,600` px, `mean Δ = 0.45`)
  - `ref-into-the-star`: **PASS `0.08%`** (`1,614 / 2,073,600` px, `mean Δ = 0.09`)
  - `ref-long-dusk`: **PASS `0.00%`** (`87 / 2,073,600` px, `mean Δ = 0.02`)
- **Direct A vs B pixel diff against clean `origin/main` (the 3 daytime/scenery views shifted by `#4984` relative to pre-`#4984` committed PNGs):**
  - `ref-high-day`: **PASS `0.134%`** (`2,785 / 2,073,600` px, `mean Δ = 0.50`)
  - `ref-into-the-ground`: **PASS `0.383%`** (`7,952 / 2,073,600` px, `mean Δ = 2.36`)
  - `ref-under-the-plate` (`origin/main @ 5279bc7f5`, `no-app-sector-link-landing,no-first-light` to avoid `#4969` teleport): **PASS `0.132%`** (`2,745 / 2,073,600` px, `mean Δ = 0.73`, `meanLuma 104.43 -> 104.53`, `0` errors)

---

## 4. Verification

- `pnpm exec biome check` on all edited TS files: **PASS (`0` issues)**.
- `pnpm --filter @arcward/render exec vitest run --project node src/terrain/`: **13/13 files, 112/112 tests PASS** (`pass-lifecycle.test.ts` + `materials.test.ts` `--repeats 5`: `2/2`, `36/36 x 5` PASS in `1.98 s`).
- `pnpm check --browser=none`: **PASS in `19 s`** (`19/19` repo checks, `@arcward/render` lint/typecheck/298 Node test files, `@arcward/web` lint/typecheck/build/306 Node test files / 1,771 tests).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/terrain/`: **7/7 files, 32/32 tests PASS** on Apple Metal 3.
- Uncached full workspace + Chromium/WebGPU `pnpm check` (`e2d343522`, `0` cached): **`pnpm check passed on e2d343522 in 43 s`** (`19/19` repo checks `2.3 s`; `@arcward/render:test:node` `300/300` / `2,134/2,134`; `@arcward/web:test:node` `312/312` / `1,815/1,815`; `@arcward/render:test:browser` `180 passed | 1 skipped (181)` / `535 passed | 1 skipped (536)` in `17.6 s`).
