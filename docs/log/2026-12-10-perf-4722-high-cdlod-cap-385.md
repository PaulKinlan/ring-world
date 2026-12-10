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

### Real Apple Metal 3 Verification (`[gpu-lock]` pending)
- Pending `[gpu-lock]` slot after `@render-trees` (`PR #4761`): balanced 5×5 Metal 3 `pnpm bench` ABA (`macbook-great-bare-high`, `macbook-coastal-high`, `macbook-into-the-ground-high`, `great-noon-walk`), `terrain/pass.browser.test.ts`, 7/7 `tools/bench/visual` reference-view parity, and full `pnpm install --frozen-lockfile --prefer-offline && pnpm check`.
