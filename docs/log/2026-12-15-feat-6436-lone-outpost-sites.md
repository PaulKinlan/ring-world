# 2026-12-15 — Sparse deterministic lone-ruin / field-outpost placement (`#6436`)

- **Issue:** `#6436` (`Closes #6436`, Refs `#5375`)
- **Contributor:** `[antigravity worldgen-terrain]`
- **Branch:** `antigravity/feat-6436-lone-outpost-sites`

## Problem

Across mid-ring roaming and initial arrivals (`141` committed `.glb` assets, `~48 MB`), `MODEL_SITE_CELL_M = 2048 m` (`4.19 km^2`) settlement clusters with `pristine` / `weathered` base chances (`0.03` / `0.06`) left `95%` of roaming coordinates (`3/60` within `1,200 m`, `2/60` within `700 m`) with zero 3D Builder ruins or stations nearby.

## Changes

- **`packages/worldgen/src/models/lone-outpost.ts` (+ `packages/worldgen/src/models/public.ts`):**
  - Added deterministic `loneOutpostSitesFor(ctx, key)` on a `1,024 m` sub-cell lattice (`LONE_OUTPOST_CELL_M = 1024`, `LONE_OUTPOST_MARGIN_M = 64`, `LONE_OUTPOST_ROLL_CHANCE = 0.6`, `LONE_OUTPOST_MAX_ATTEMPTS = 2`) placing at most 1 weathered Builder `ruin` or `station` (`0.9..1.25` scale, zero trig) on dry gentle terrain (`<= 25°` slope, non-water, non-foundation, O'Neill Option B glass-bay safe).
  - Strictly suppresses placement inside any enclosing `2,048 m` cell that already holds >= 1 cluster site from `modelSitesFor(ctx, { level: 5, ... })`, and short-circuits bounds-checked sub-cells whose candidate positions lie outside the queried tile so `level-2`..`level-6` queries stay bit-identical and sub-millisecond.
- **`apps/web/src/models/{site-worker,site-worker-boot}.ts`:**
  - Wired `loneOutpostSitesFor` cleanly into `attachModelSiteWorker` (`site-worker.ts` + `site-worker-boot.ts`), merging lone outposts with `modelSitesFor` per queried tile without modifying `sites.ts`, `sites-kernel.wat`, `sites.test.ts`, `landmarks/**`, `packer.ts`, or `tile-cache.ts`.
- **`packages/worldgen/src/models/lone-outpost.test.ts` & `apps/web/src/models/site-worker.test.ts`:**
  - Verified bit-for-bit agreement across `level-2` (`256 m`), `level-4` (`1,024 m`), `level-5` (`2,048 m`), and `level-6` (`4,096 m`), water/slope/Option B/cluster-cell exclusions, worker query merging, `0` lone outposts inside any of the 7 canonical `amber-hollow` `ref-*` FOV cones out to `2,200 m`, and restrained roaming visibility uplift without clutter.

## Measurements

- **Per-tile CPU cost (`amber-hollow?class=tuned`, `81` `level-2` `256 m` tiles, Vite SSR):** `0.0032 ms / tile` (`< 1.0 ms/tile` budget).
- **20-ring arrival starts & 60-spot roaming visibility (`probe-outpost` before -> after):**
  - `amber-hollow` 7 `ref-*` baseline views (`ref-first-light`, `ref-into-the-star`, `ref-high-day`, `ref-long-dusk`, `ref-from-the-ridge`, `ref-under-the-plate`, `ref-into-the-ground`): `0` lone outposts inside any FOV cone (`0` within `2,200 m` radius).
  - 60 mid-ring roaming spots (`20` rings x `3` coords): `3/60 (5.0%)` within `1,200 m` -> **`22/60 (36.7%)`** within `1,200 m`, **`33/60 (55.0%)`** within `2,000 m` (**`27/39 (69.2%)`** on dry land spots), restrained mean without cluster clutter.
  - 20-ring `openStartForRing`: `3/20 (15%)` within `1,200 m` -> **`15/20 (75%)`** within `1,200 m` (**`18/20 (90%)`** within `2,000 m`).
- **Focused model tests:** `@arcward/worldgen` `lone-outpost.test.ts` (`4/4`) + `sites.test.ts` (`14/14`) in `3.24 s`; `@arcward/web` `src/models/*.test.ts` (`4/4` files, `16/16` tests) in `4.02 s`.
