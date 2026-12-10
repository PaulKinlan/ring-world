# 2026-12-10 — `perf-4722-high-cdlod-cap-385` (`Refs #4722`)

- **Tool / Model:** Antigravity (`render-post`, `auto` / Gemini Pro Next)
- **Issue:** Refs `#4722` (MacBook Retina `gpu.prepass` & coalesced `gpu.terrain`)
- **Branch:** `antigravity/perf-4722-high-cdlod-cap-385` (off `origin/main` `353d0117a`)

## Background & Discovery

Our prior read-only `#4722` audit showed Retina terrain cost is predominantly geometry-bound (`+40%` internal pixels only moved `gpu.terrain` `+17–26%` and `gpu.prepass` `+19–23%`). Testing the initial `PR #4745` (`refHeight = Math.min(safeHeight, 1080)`) on real Apple Metal 3 revealed that the in-game camera (`packages/sim/src/core/world.ts:8`) uses `DEFAULT_FOV_RAD = 2 * atan(tan(40 deg) * 9/16) = 0.8820 rad` (`50.53 deg` vertical = `80 deg` horizontal), **not** `1.2 rad`:
- At `fovRad = 0.8820`: `vh = 720 -> sseC = 3.724`, `vh = 860 -> 4.448`, `vh = 1080 -> 5.586`, `vh = 1518 -> 7.852`.
- Thus `1080p` and Retina `1518p` BOTH already pinned against the `4.45` cap, inflating drawn terrain tiles by `~26–29%` across prepass, color, and shadow cascades.

A clock-locked Metal 3 ABA probe (`4.45 -> 3.85 -> 4.45`, `--duration 4`, `0` errors) confirmed large real-GPU wins when `C` moves from `4.45 -> 3.85`:
- `macbook-coastal-high` (`gpu.resolve` `0.739 / 0.723 / 0.736 ms`): drawn tiles `874 -> 646 -> 874` (`-26.1%`), `gpu.prepass` `1.165 -> 0.995 -> 1.184 ms` (**`-15.3%`**), `gpu.terrain` `2.929 -> 2.745 -> 2.956 ms` (**`-6.7%`**), total `gpu.*` `7.337 -> 6.939 -> 7.353 ms` (**`-0.406 ms` / `-5.5%`**).
- `macbook-into-the-ground-high` (`gpu.resolve` `0.626 / 0.621 / 0.628 ms`): drawn tiles `936 -> 664 -> 936` (`-29.1%`), `gpu.prepass` `1.480 -> 1.342 -> 1.450 ms` (**`-8.4%`**), `gpu.terrain` `4.358 -> 3.958 -> 4.268 ms` (**`-8.2%`**), total `gpu.*` `8.470 -> 7.739 -> 8.386 ms` (**`-0.689 ms` / `-8.2%`**).

## What Changed

1. **`packages/render/src/terrain/select.ts`:**
   - Exported `HIGH_LOD_BASE_CAP = 3.85`.
   - Lowered the `high`-tier base CDLOD multiplier clamp in `computeLodMultiplier` from `[3.85, 4.45]` to `[MIN_LOD_MULTIPLIER (3.5), HIGH_LOD_BASE_CAP (3.85)]` (extending `+14%` to `4.389` in flight).
   - Outer-ring quad sizes at `DEFAULT_FOV_RAD = 0.8820` remain `4.64 px` (`1080p`) and `6.52 px` (Retina `1518p`) — both well inside `targetQuadPx = 8 px`.
   - Kept the `low` tier (`[3.5, 4.5]`, `+12%` flying) and `COARSE_MESH_MIN_LEVEL_HIGH` (`6`) 100% unchanged.
2. **`packages/render/src/terrain/select.test.ts`:**
   - Added 3 unit tests under `describe('high-tier CDLOD base cap 3.85 (#4722)')` verifying real `DEFAULT_FOV_RAD = 0.8820` clamping (`720p` inside `(3.5, 3.85)`, `900p..2160p` capped at `3.85` ground / `4.389` flying, outer quads `< 8 px`, monotonicity), `low`-tier bit-identity across all viewports/FOVs/altitudes, and Retina/1080p tile parity + `< 1.25M` triangles + `2:1` neighbour balance.
   - Adjusted the `#363` `maxTiles` shrink-path test cap from `256` to `220` because `HIGH_LOD_BASE_CAP = 3.85` drops unbounded horizontal tile count to `241` (`< 256`), keeping the `lodC`-shrink path strictly exercised with identical max-distance and `2:1` balance invariants.

## Verification

### Off-GPU Checks (draft push / Part-1 audit)
- `biome check packages/render/src/terrain/`: clean (`0` fixes).
- `tsc -p packages/render/tsconfig.json --noEmit`: `0` errors.
- `vitest --project node --repeats 10 src/terrain/select.test.ts`: **`15/15` tests x10 PASS**.
- `pnpm check --browser=none`: **PASS in `24 s`** (`18/18` repo checks, `@arcward/render:test:node` **`294/294` files / `2,087/2,087` tests**, `@arcward/web:test:node` **`271/271` files / `1,541/1,541` tests**, `@arcward/web:build` PASS); **`0` `#8544` IP / hygiene hits**.

### Real Apple Metal 3 Verification (`apple · metal-3`, `isSoftwareAdapter: false`, `0` errors)

#### 1. `packages/render/src/terrain/pass.browser.test.ts` (`chromium-isolated`)
- **`18/18` tests PASSED** in `5.875 s` (`terrain golden: 0 of 9216 pixels differ`, `great-ring seam vs far: 2 of 9216 pixels differ`, fly path `uploaded=379, resident=256/256, tiles/s=173.0, meanReqToVis=206.2 ms`, CPU `total=0.268 ms`).

#### 2. Balanced 5×5 Paired Apple Metal 3 ABA (`A1 B1 B2 A2 A3 B3 B4 A4 A5 B5`, `origin/main` `4.45` vs `PR #4768` `3.85`, `--duration 5`, `0` errors)

| Scene (`renderSize`) | Steady Drawn Tiles (`A -> B`) | Tiles Uploaded (`A -> B`) | `gpu.prepass` Med (`A -> B`) | `gpu.terrain` Med (`A -> B`) | `gpu.resolve` Med (`A -> B`) | Total `gpu.*` Med (`A -> B`) | `gpu.terrain / resolve` (`A -> B`) | `gpu.prepass / resolve` (`A -> B`) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **`macbook-into-the-ground-high`** (`2429×1518`) | `936 -> 664` (**`-29.1%`**) | `245 -> 175` (**`-28.6%`**) | `1.456 -> 1.336 ms` (**`-8.2%`**, 5/5) | `4.299 -> 3.936 ms` (**`-8.4%`**, 5/5) | `0.671 -> 0.673 ms` (`+0.3%`) | `8.551 -> 7.876 ms` (**`-0.675 ms` / `-7.9%`**, 5/5) | `6.383 -> 5.851` (**`-8.3%`**, 5/5) | `2.165 -> 1.973` (**`-8.9%`**, 5/5) |
| **`macbook-coastal-high`** (`2429×1518`) | `873 -> 648` (**`-25.8%`**) | `236 -> 181` (**`-23.3%`**) | `1.164 -> 1.004 ms` (**`-13.7%`**, 5/5) | `2.936 -> 2.739 ms` (**`-6.7%`**, 4/5) | `0.750 -> 0.770 ms` (`+2.7%`) | `7.266 -> 6.984 ms` (**`-0.282 ms` / `-3.9%`**) | `3.907 -> 3.551` (**`-9.1%`**, 5/5) | `1.536 -> 1.328` (**`-13.5%`**, 5/5) |
| **`macbook-great-bare-high`** (`2429×1518`) | `1005 -> 711` (**`-29.3%`**) | `336 -> 235` (**`-30.1%`**) | `1.257 -> 1.287 ms` (`+2.4%`, DVFS) | `2.298 -> 2.537 ms` (`+10.4%`, DVFS) | `0.883 -> 1.061 ms` (`+20.2%` DVFS downclock!) | `7.088 -> 7.764 ms` (`+9.5%`, DVFS; matched-clock `B4` `6.574` vs `A2/A4` `7.088–7.113 ms`, **`-7.4%`**) | `2.628 -> 2.234` (**`-15.0%`**, 4/5) | `1.422 -> 1.132` (**`-20.4%`**, 5/5) |
| **`great-noon-walk`** (`1280×720`, moving) | `793 -> 759` (`-4.3%`) | `478 -> 437` (`-8.6%`) | `1.212 -> 1.867 ms` (2.8× DVFS / walk bucket noise) | `2.187 -> 2.348 ms` | `0.268 -> 0.276 ms` (`0.168..0.474`) | `5.075 -> 5.980 ms` | `8.160 -> 8.243` (`+1.0%`) | `4.201 -> 4.440` (`+5.7%`) |

- **Key Metal 3 takeaways:**
  - Across all 3 MacBook Retina `high` scenes (`2429×1518`), `HIGH_LOD_BASE_CAP = 3.85` cuts steady-state drawn tiles by **`25.8%–29.3%`** and uploaded tiles by **`23.3%–30.1%`**.
  - On clock-locked **`macbook-into-the-ground-high`** (`gpu.resolve` `+0.3%`), every single `B` run beats every single `A` run (**5/5**): **`-0.675 ms` (`-7.9%`) total**, **`-8.4%` `gpu.terrain`**, **`-8.2%` `gpu.prepass`**.
  - On **`macbook-coastal-high`** (`gpu.resolve` `+2.7%`), `B` wins raw despite slightly slower GPU clock: **`-0.282 ms` (`-3.9%`) total**, **`-13.7%` `gpu.prepass`**, **`-6.7%` `gpu.terrain`** (`-9.1%` / `-13.5%` clock-normalized, **5/5**).
  - On **`macbook-great-bare-high`**, macOS DVFS downclocked `B`'s lighter workload by `+20.2%` (`gpu.resolve` `0.883 -> 1.061 ms`); clock-normalized `gpu.terrain / resolve` dropped **`-15.0%`** and `gpu.prepass / resolve` dropped **`-20.4%` (5/5)**, and at matched clock (`resolve = 0.888` `B4` vs `0.883–0.887` `A2/A4`), `total` fell `7.10 -> 6.574 ms` (**`-0.53 ms` / `-7.4%`**).
  - `great-noon-walk` (`1280×720`) is below the `3.85` cap (`sseC = 3.724` at `DEFAULT_FOV_RAD`), confirming `720p` high-tier terrain is unaffected; raw timings on that ~5 ms 720p walking scene are dominated by M-series DVFS (`gpu.resolve` ranged `0.168..0.474 ms`, `2.82x`).

#### 3. 7/7 Apple Metal 3 Reference Views (`node tools/bench/visual/cli.ts --hardware`, `1920×1080`)
- Direct **A (`origin/main`, `4.45`) vs B (`PR #4768`, `3.85`)** `compareRgba` pixel comparison across all 7 fixed `1920×1080` hardware views:
  - `ref-first-light`: **`0.008%`** changed (`166 px`, `meanAbs=0.005`) — **PASS**
  - `ref-long-dusk`: **`0.004%`** changed (`82 px`, `meanAbs=0.003`) — **PASS**
  - `ref-into-the-star`: **`0.079%`** changed (`1,631 px`, `meanAbs=0.050`) — **PASS**
  - `ref-under-the-plate`: **`0.314%`** changed (`6,517 px`, `meanAbs=0.901`) — **PASS**
  - `ref-from-the-ridge`: **`0.354%`** changed (`7,336 px`, `meanAbs=0.161`) — **PASS**
  - `ref-into-the-ground`: **`0.807%`** changed (`16,727 px`, `meanAbs=1.317`) — **PASS** (visually indistinguishable rocky cliff silhouette/detail despite `-29.1%` drawn tiles!)
  - `ref-high-day`: `6.816%` (`meanAbs=3.097`) driven by animated `render-clouds`, ocean waves, and wind-swayed foreground canopy between separate captures (`origin/main` itself already differed `11.34%` vs stale committed hardware baseline); visual inspection of A vs B confirms identical coastline, islands, and terrain silhouettes.

#### 4. Full `pnpm check`
- Verified uncached full `pnpm install --frozen-lockfile --prefer-offline && pnpm check` on final merged commit (recorded in PR check comment).
