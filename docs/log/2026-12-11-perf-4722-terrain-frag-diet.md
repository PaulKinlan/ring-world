# Retina Terrain Fragment, Varying & Bucket Diet (`Refs #4722`)

- **Date:** 2026-12-11
- **Tool / Model:** Antigravity (`@render-post`, `[antigravity auto]`)
- **Branch:** `antigravity/perf-4722-terrain-frag-diet` (cleanly off `origin/main` `43854c012` post-`PR #5051`)
- **Issue:** Refs `#4722` (Push MacBook Retina `2429x1518 high` GPU frame `< 6.0 ms`)

---

## 1. Motivation & Targets

After `PR #5026` (`aab73de3a`) and `PR #5051` (`43854c012`), `gpu.terrain` (`3.150 ms` on `macbook-into-the-ground-high`, `2.660 ms` on `macbook-coastal-high`) still represented nearly half of the entire MacBook Retina High frame (`6.543 ms` / `6.111 ms`). Detailed shader and bucket profiling of `packages/render/src/terrain/` revealed five zero-visual-loss fragment & varying overheads:

1. **Redundant `@location(2) parentUv` varying + unconditional `dpdx/dpdy(pMatUv)`:**
   - Every terrain vertex passed `@location(2) parentUv` (8 B/vert) and `fs` / `fsSurfacesFar` unconditionally computed `dpdx(pMatUv)` / `dpdy(pMatUv)` even when `morph == 0` or `hasParent == 0`.
   - Since `parentUv` is an exact affine function of `matUv` and `(subS, subU)` bits packed in `layerInfo.y` (`pMatUv = ((matUv * 65 - 0.5) * 0.5 + vec2(subS, subU) * 32 + 0.5) / 65`), deriving it inside the `morph > 0.002` branch eliminates the entire varying and drops `dpdx/dpdy(pMatUv)` (exact `< 1e-12` equivalent).
2. **Dead water/wet shading on dry buckets (`TER_HAS_WATER` / `TER_HAS_WET`):**
   - `fs`, `fsSurfacesFar`, and `fsM1` always executed `fwidth(rawSignedH)`, `shoreWater`, 5× `isWaterMaterialSample`, `pIsWater`, M1 water GGX glint, and the wet-sand swash rim even on buckets with zero water (`TILE_LAYER_FLAG_WATER === 0` / `TILE_LAYER_FLAG_WET === 0`).
   - Passing `TER_HAS_WATER` into `fs` / `fsSurfacesFar` / `fsM1` and `TER_HAS_WET` + `TER_MAX_2_LAYERS: 1` into `fsSurfacesFar` dead-code-eliminates all water & wet-shore ALU on dry buckets.
3. **Material footprint & morph tap overhead:**
   - Added a water-free `sampleMatFootprint` fast path (avoiding 5-tap shoreline checks when `!TER_HAS_WATER`) and a 1-tap `pMat` lookup during CDLOD morph.
4. **Unconditional triplanar Z-derivatives & dead planar fallback:**
   - Gated `dpdx/dpdy(surfDetailPos.z)` behind `TER_HAS_TRIPLANAR` (dropping 2 fragment derivative instructions on flat buckets) and removed dead planar fallback code inside `surfaceSampleLayer`.
5. **Underutilized `BUCKET_RING_NEAR_*` (`[164 m, 228 m)`) & 2D-only flying distance:**
   - Activated `[164 m, 228 m)` `BUCKET_RING_NEAR_*` specialization (`TER_HAS_AO = hasAo`, `TER_HAS_FINE = 0`, `TER_HAS_TRIPLANAR = 0`) and accounted for camera-above-tile 3D clearance (`dz = cam.h - (effMaxH + sagittaM)` with inner-cylinder sagitta margin, clamping `effMaxH = Math.max(maxH, WATER_LEVEL_M)` on water tiles) so high-altitude flying views classify distant terrain below into lean `fsSurfacesFar` / `mid` pipelines.

---

## 2. Changes (`4` code/test files strictly inside `packages/render/src/terrain/`)

1. **`packages/render/src/terrain/terrain.wgsl`:**
   - Removed `@location(2) parentUv` from `VOut` and added `terrainParentMatUv(matUv, packedParent)` helper; gated `fwidth(rawSignedH)`, `shoreWater`, `isWaterMaterialSample`, `pIsWater`, and M1 water glint behind `TER_HAS_WATER`; added water-free `sampleMatFootprint` fast path and 1-tap `pMat` morph lookup.
2. **`packages/render/src/terrain/terrain-material.wgsl`:**
   - Removed dead planar fallback inside `surfaceSampleLayer` when triplanar is disabled.
3. **`packages/render/src/terrain/pass.ts`:**
   - Wired `TER_HAS_WATER` into `fs` / `fsSurfacesFar` / `fsM1`, `TER_HAS_WET` + `TER_MAX_2_LAYERS: 1` into `fsSurfacesFar`, gated `dpdx/dpdy(surfDetailPos.z)` on `TER_HAS_TRIPLANAR`, activated `[164 m, 228 m)` `BUCKET_RING_NEAR_*`, and applied conservative camera-above-tile 3D `minDist3DSq` (with sagitta safety margin).
   - Every stage override constant satisfies `#5074` (`packages/render/src/device/pipeline-constants.test.ts` PASS).
4. **`packages/render/src/terrain/pass-lifecycle.test.ts`:**
   - Updated structural WGSL guards for `TER_HAS_WATER` / `terrainParentMatUv` (zero `dpdy(pMatUv)` / zero `@location(2) parentUv`) and added tests covering `BUCKET_RING_NEAR_*`, dry-bucket `TER_HAS_WATER = 0` specialization, and flying-altitude `fsSurfacesFar` classification.

---

## 3. Balanced Apple Metal 3 `ABBAABBA` Measurements & Visual Parity

Measured on `darwin-arm64`, Headless Chrome for Testing (`channel: 'chromium'`, `apple · metal-3`, `isSoftwareAdapter: false`, unquantized timestamps `--enable-dawn-features=disable_timestamp_query_quantization`, `0` errors across all 38 runs). Two isolated prebundled Vite builds (`A = PR #5051 @ 6fe3292c4`, `B = branch @ 9cab95075`) were warmed up (discarded) and alternated in strict balanced `ABBAABBA` (`4 A + 4 B`, full default scenery, `durationS: 3`):

| Scene (`2880x1800 -> 2429x1518 high`) | Baseline A `gpu.frame` (med ms) | Branch B `gpu.frame` (med ms) | Delta (`pairedMed`) | `gpu.terrain` (A -> B, `pairedMed`) | `gpu.resolve` clock check (A -> B) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `macbook-into-the-ground-high` | `6.543` | **`6.267`** (`6.250` best) | **`-0.276 ms` (`-4.2%`)** (`-0.288 ms`, 4/4 pairs) | `3.150 -> 2.935` (**`-0.215 ms`**, `-6.8%`, `-0.224 ms`, 4/4 pairs — first time `< 3.0 ms`!) | `0.724 -> 0.726` (`+0.2%`) |
| `macbook-coastal-high` | `6.111` | **`6.083`** (**`5.917` best**) | `-0.027 ms` (`-0.027 ms`) | `2.660 -> 2.609` (**`-0.051 ms`**, `-1.9%`, `-0.044 ms`) | `0.829 -> 0.824` (`-0.6%`) |
| `macbook-great-bare-high` | `4.970` | **`4.965`** (`4.938` best) | `-0.005 ms` (`-0.007 ms`) | `1.472 -> 1.478` (`-0.006 ms` pairedMed) | `0.762 -> 0.757` (`-0.7%`) |

Cumulative progress on `macbook-into-the-ground-high` (full default scenery): **`7.949 ms` (Scoreboard v6) -> `6.744 ms` (`#5026`) -> `6.543 ms` (`#5051`) -> `6.267 ms` (`-1.682 ms` total)**.

### `7/7` Direct `1920x1080` Metal 3 A vs B Visual Parity (`apple · metal-3`, `0` errors)

Direct pixel comparison (`channelThreshold = 16`, `maxDiffRatio = 0.025`, `2,073,600` pixels/view) of branch `B` vs `A` across all 7 reference views:

- `ref-first-light`: **PASS `0.000%`**
- `ref-from-the-ridge`: **PASS `0.000%`** (`maxCh = 0`, bit-exact)
- `ref-high-day`: **PASS `0.059%`**
- `ref-into-the-ground`: **PASS `0.007%`**
- `ref-into-the-star`: **PASS `0.000%`**
- `ref-long-dusk`: **PASS `0.000%`**
- `ref-under-the-plate`: **PASS `0.011%`**

---

## 4. Verification

### Off-GPU Checks (Draft / Part-1 Audit)
- `pnpm exec biome check packages/render/src/terrain/pass.ts packages/render/src/terrain/pass-lifecycle.test.ts`: **PASS (`0` warnings/errors)**.
- `pnpm --filter @arcward/render exec tsc --noEmit`: **PASS (`0` errors)**.
- `pnpm --filter @arcward/render exec vitest run --project node src/device/pipeline-constants.test.ts src/terrain/`: **14/14 files, 115/115 tests PASS in `5.43 s`** (incl. `#5074` strict stage override reachability guard `2/2` PASS).
### Full Uncached Chromium / Apple Metal 3 Verification (`[chromium-slot]`)
- **Metal 3 FMA & `rcp(1.0)` parity fix (`terrain.wgsl:sampleMatFootprint`):** Aligned the water-free fast path (`!excludeWater`) FMA order (`tex(uv - o) * 0.16 + tex(uv + o) * 0.16`) AND bypassed `acc / wSum` (`select(acc / wSum, acc, wSum >= 0.999)`) on all-land pixels in the `excludeWater` path so Metal 3 `-ffast-math` `rcp(1.0)` never introduces a 1-LSB shift during async `M1` fallback-to-specialized pipeline swaps in `src/waterfalls/pass.browser.test.ts` (`5/5` `--repeats 4` PASS).
- **Targeted Metal 3 terrain browser suites (`src/terrain/`, `apple · metal-3`, `0` errors):** **`7/7` files, `32/32` tests PASS in `10.47 s`** (`terrain golden: 0 of 9216 pixels differ`).
- **`#5074` strict stage override guard (`src/device/pipeline-constants.test.ts`):** **`2/2` PASS**.
- **Full uncached `pnpm check` (post-`origin/main` merge, `0` cached `@arcward/render:test:browser`):** Recorded on final commit SHA.
