# 2026-12-10 — `perf-4722-retina-cdlod-cap` (`Refs #4722`, candidate #1)

- **Tool / Model:** Antigravity (`render-post`, `opus-5.5-high`)
- **Issue:** Refs `#4722` (MacBook Retina `gpu.prepass` and coalesced `gpu.terrain`)
- **Branch:** `antigravity/perf-4722-retina-cdlod-cap` (off `origin/main` `e29ad3949`)
- **Approved scope:** candidate #1 from the read-only audit (board `#11745`, greenlit in `#11746`). Candidate #2 (stride-2 coarse mesh from L4) is held until paired ABA numbers for #1 exist.

## Why (audit summary)

I took the `#4575` pixel-cap A/B (`docs/log/gpu/2026-12-10-perf-4575-macbook-retina-pixel-cap.json`: 3.69 -> 5.18 Mpx, +40% pixels) and fitted `T = fixed + a * Mpx` to each pass. The pixel jump moves `gpu.terrain` by only +17-26% and `gpu.prepass` by +19-23%. The fit gives these resolution-independent (geometry) costs:

| Scene | `gpu.terrain` fixed | `gpu.prepass` fixed |
| --- | --- | --- |
| great-bare | ~1.14 ms | ~0.54 ms |
| coastal | ~1.14 ms | ~0.72 ms |
| into-the-ground | ~2.72 ms | ~0.88 ms |

So most of the Retina terrain cost is geometry, which explains why the fragment-side varying packs (`#4727`, `#4729`) measured neutral.

`computeLodMultiplier('high')` derived C from the internal viewport height and capped it at 4.45. Retina (`vh = 1518`) therefore hit the cap while 1080p used 3.854. Tile count scales as C^2, so Retina drew about 35-44% more terrain triangles than 1080p. Each of those triangles is transformed by the heavy `computeTerrainVert` in the prepass, the color pass and the shadow cascades.

## What changed

1. **`packages/render/src/terrain/select.ts`:**
   - New exported constant `HIGH_LOD_REFERENCE_HEIGHT_PX = 1080`.
   - The `high` branch of `computeLodMultiplier` now computes its focal length from `min(viewportHeight, 1080)`. Above 1080 px, higher-DPR internal buffers keep 1080p's angular geometric density (outer-ring quads at about 4.5 px, against `targetQuadPx = 8`).
   - Narrow-FOV zoom still raises C up to the existing 4.45 cap (5.0 when flying), and the flying extension is unchanged.
   - Every viewport <= 1080 px is bit-identical, at any FOV or altitude. The `low` tier is unchanged.
   - The WASM selector receives `baseLodC` from this function, so the WASM and TS selection paths stay consistent.
2. **`packages/render/src/terrain/select.test.ts`:** new `describe` with 3 tests:
   - Bit-identity against a verbatim copy of the pre-#4722 formula for `vh` in `[1..1080]` x 6 FOVs x 4 altitudes. Also checks that the low tier is untouched.
   - Viewports from 1081 to 2880 px reuse the 1080p C, on the ground and in flight. Legacy Retina hit 4.45 and the new value is lower. Narrow-FOV zoom at 1518 equals zoom at 1080 and still exceeds the base C. C is monotonic non-decreasing in viewport height.
   - On the 3 Retina bench cameras, `selectTiles` at `vh = 1518` returns exactly the 1080p tile set. Triangle count is <= 0.75x the pre-#4722 Retina counts, and the CDLOD neighbour level delta stays <= 1.

## Measured off-GPU (`selectTiles`, `debugRing()`, fov 1.2, aspect 1.6, frustum-culled, `high`)

| Camera | Pre-#4722 Retina (C=4.45 / 4.726 flying) | Now (`vh = 1518`) | Triangles |
| --- | --- | --- | --- |
| walk `h = 1.7 m`, pitch 0.05 | 221 tiles (147 fine / 74 coarse), 1.450M tris | 163 tiles (109 / 54), 1.073M tris | **-26.0%** |
| coastal `h = 14 m`, pitch -0.16 | 236 tiles (162 / 74), 1.581M tris | 166 tiles (112 / 54), 1.099M tris | **-30.5%** |
| alt175 `h = 175 m`, pitch 0.07 | 274 tiles (188 / 86), 1.834M tris | 208 tiles (134 / 74), 1.337M tris | **-27.1%** |

Fine tile = 64x64 quads x 2 + 4 skirts = 8,704 tris. Coarse (L >= 6 on `high`) = 2,304 tris. The saving applies to every terrain draw (prepass, color and shadows) and also lowers resident tile and upload pressure.

## Verification

### Off-GPU (draft push / Part-1 audit)
- `biome check packages/render/src/terrain/`: clean.
- `tsc -p packages/render/tsconfig.json --noEmit`: 0 errors.
- `vitest --project node src/terrain/select.test.ts --repeats 5`: **15/15 tests PASS**.
- `pnpm check --browser=none`: **PASS in 26 s**:
  - 17/17 repo checks.
  - `@arcward/render:test:node`: **294/294 files, 2,083/2,083 tests**.
  - `@arcward/web:test:node`: **269/269 files, 1,532/1,532 tests**.
  - `@arcward/web:build`: PASS.

### Real Apple Metal 3 Verification (`[gpu-lock]` on `12e82b7f9`, merged `origin/main` `d1f7fc9af`) — **STATUS: NO-OP AT REAL `DEFAULT_FOV_RAD = 0.8820` — DO NOT MERGE AS WRITTEN**

1. **Correctness (`terrain/pass.browser.test.ts`, `chromium-isolated`):** **`18/18` tests PASS in `4.61 s`** (`terrain golden: 0 of 9216 pixels differ`, `great-ring seam vs far: 2 of 9216 pixels differ`, fly path zero cracks/holes).
2. **Balanced 5×5 Paired Metal 3 `pnpm bench` (`A1 B1 B2 A2 A3 B3 B4 A4 A5 B5`, `--headless --duration 4`, `0` errors, `isSoftwareAdapter: false`):**
   - **Critical discovery (`render:render.terrain.drawn`):** The real game camera (`packages/sim/src/core/world.ts:8`) uses `DEFAULT_FOV_RAD = 2 * atan(tan(40 deg) * 9/16) = 0.8820 rad` (`50.53 deg` vertical = `80 deg` horizontal), **not** the `1.2 rad` test default used in `select.test.ts`.
   - At `fovRad = 0.8820`: `vh = 720 -> sseC = 3.724` (clamped `3.850`), `vh = 860 -> 4.448`, `vh = 1080 -> 5.586` (already clamped `4.450`), `vh = 1518 -> 7.852` (already clamped `4.450`).
   - Consequently, `refHeight = Math.min(safeHeight, 1080)` hit `4.450` in **both A and B** on all 4 scenes: `macbook-coastal-high` drew `870–875` vs `867–873` tiles (`gpu.prepass` `1.158 -> 1.173 ms`, `gpu.terrain` `2.915 -> 2.996 ms`), and `macbook-into-the-ground-high` drew `936` vs `933–936` tiles (`gpu.prepass` `1.450 -> 1.450 ms`, `gpu.terrain` `4.282 -> 4.306 ms`). On `macbook-great-bare-high`, raw medians shifted (`8.038 -> 6.592 ms`) purely from `gpu.resolve` DVFS drift (`1.035 -> 0.814 ms`; `gpu.terrain / gpu.resolve` was `2.658 -> 2.651`, `-0.3%`).
3. **Follow-Up Clock-Locked ABA Probe (`C = 4.45 -> 3.85 -> 4.45` at real `DEFAULT_FOV_RAD = 0.8820`, `--headless --duration 4`, `0` errors):**
   - Confirmed the original geometry-bound thesis IS real and huge when `C` actually moves from `4.45 -> 3.85` (keeping outer-ring quads at `4.64 px` @ 1080p and `6.52 px` @ Retina `1518p`, both well inside `targetQuadPx = 8 px`):
     - **`macbook-coastal-high`** (`gpu.resolve` locked `0.739 / 0.723 / 0.736 ms`):
       - `render:render.terrain.drawn`: `874 -> 646 -> 874` (**`-26.1%`**)
       - `gpu.prepass`: `1.165 -> 0.995 -> 1.184 ms` (**`-0.180 ms` / `-15.3%`**)
       - `gpu.terrain`: `2.929 -> 2.745 -> 2.956 ms` (**`-0.198 ms` / `-6.7%`**)
       - **Total `gpu.*`**: `7.337 -> 6.939 -> 7.353 ms` (**`-0.406 ms` / `-5.5%` total frame**)
     - **`macbook-into-the-ground-high`** (`gpu.resolve` locked `0.626 / 0.621 / 0.628 ms`):
       - `render:render.terrain.drawn`: `936 -> 664 -> 936` (**`-29.1%`**)
       - `gpu.prepass`: `1.480 -> 1.342 -> 1.450 ms` (**`-0.123 ms` / `-8.4%`**)
       - `gpu.terrain`: `4.358 -> 3.958 -> 4.268 ms` (**`-0.355 ms` / `-8.2%`**)
       - **Total `gpu.*`**: `8.470 -> 7.739 -> 8.386 ms` (**`-0.689 ms` / `-8.2%` total frame**)
4. **Recommendation:** Do NOT merge `PR #4745` as written (`refHeight = min(safeHeight, 1080)` is a no-op at `DEFAULT_FOV_RAD = 0.8820`). Instead, open a dedicated PR lowering the `high` base cap `4.45 -> 3.85` (plus full 7/7 `tools/bench/visual` check and 5×5 Metal 3 ABA) if approved by coordinator.
