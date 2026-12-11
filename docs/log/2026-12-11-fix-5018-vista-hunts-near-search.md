# Log — `#5018` `worldgen/vista-hunts`: stepped near search (`3 km -> 10 km -> 30 km`)

- **Date:** 2026-12-11
- **Agent:** `[antigravity auto]` (`worldgen-terrain`)
- **Branch:** `antigravity/fix-5018-vista-hunts-near-search`
- **Tracking:** `Closes #5018`

## Root cause

In `packages/worldgen/src/vista-hunts/hunt.ts`, `walkPool` only queried `featuresNear(ctx, start, 3_000)`. On rings whose origin `(0, 0)` sits in open sea or flat land (such as `/r/tavu-mirel?class=small`), `walkPool` returned `[]`, causing every `first: 'walk'` template to fall back immediately to `sectorPool` (269–465 km away across all seven days of 2026-12-05..2026-12-11).

Naively calling `featuresNear(ctx, start, 30_000)` scans ~43,100 `256 m` walking cells and thrashes `WALK_CACHE_LIMIT = 4096`, regressing open-water rings (`tuned/amber-hollow`) from `4 ms` to `2,659 ms` and `small/tavu-mirel` to `1,148 ms` (violating the `200 ms` budget).

## What changed

- `packages/worldgen/src/vista-hunts/hunt.ts`:
  - Replaced fixed `WALK_RADIUS_M = 3_000` with stepped `WALK_RADII_M = [3_000, 10_000, 30_000]`.
  - Preserved choice VH1 (one deterministic hunt per ring per UTC day, measured from the ring origin / `options.start`).
  - Step 1 (`3 km`) calls `featuresNear(ctx, startPos, 3_000)` unchanged, keeping rings with features near the origin (`great/amber-hollow`) bit-identical and stopping before widening.
  - For `first: 'walk'` templates (and the midday fallback when `3 km` is empty), lazily widens to `10 km` and then `30 km` via `widenedWalkPool`:
    - Evaluates a deterministic coarse height grid (`1,000 m` stride at `10 km`, `1,500 m` stride at `30 km`) inside the annulus, scoring dry land by local relief + elevation and splitting up to `4` well-separated `2 km` `featuresNear` anchor probes across inland relief and coastal shorelines (falling back to shallow shoals `h > waterLevelM - 45` only when no coarse sample is dry).
    - Merges with any `sectorFeatures` landmarks inside `radiusM`, filters strictly to `dist <= radiusM`, deduplicates, and sorts best-first by `(score desc, id asc)`.
    - Zero `**` operators (`determinism` repo check clean).
- `packages/worldgen/src/vista-hunts/vista-hunt.test.ts`:
  - Added regression test verifying `/r/tavu-mirel?class=small` (`2026-12-05..2026-12-11`) now gets near hunts (`<= 30 km`, 4 of 7 days at `29.0 km` while keeping longer sector hunts), VH1 determinism across fresh `RingContext`s, the intermediate `10 km` step, and `great/amber-hollow` `<= 3 km` parity.

## Measurements

- `/r/tavu-mirel?class=small` (`2026-12-05..2026-12-11`):
  - Before: all 7/7 days at `268.8–464.5 km` (`0/7` near).
  - After: 4/7 days (`first: 'walk'` templates) at `29.0 km` (ridge/peak) and 3/7 days (`first: 'sector'` templates) at `268.8–450.7 km`.
- Performance (`vista-hunt.test.ts --repeats 3`, 4 runs):
  - `great/amber-hollow` `measureBudget`: **`6.5–8.3 ms`** normalised (budget `200 ms`).
  - Open-water `tuned/amber-hollow` (`still sets a hunt...`): **`~55 ms`** (vs `2,659 ms` naive `featuresNear(30_000)`).
  - Full 7-day week on `small/tavu-mirel`: **`~280 ms`** (`~40 ms/day`, vs `1,148 ms` naive).

## Checks

- `pnpm --filter @arcward/worldgen exec vitest run src/vista-hunts/vista-hunt.test.ts --repeats 3`: PASS (`7/7` × 4)
- `pnpm --filter @arcward/sim exec vitest run src/vista-hunts/check.test.ts`: PASS (`5/5`, 108 real-light ring+date solves)
- `pnpm --filter @arcward/web exec vitest run --project node src/vista-hunts/model.test.ts src/vista-hunts/boot.test.ts`: PASS (`15/15`)
- `pnpm --filter @arcward/worldgen typecheck && pnpm --filter @arcward/worldgen lint`: PASS
- `pnpm check --browser=none`: recorded on PR / board after commit. Full `pnpm check` (incl. Chromium/WebGPU) queued for `[chromium-slot]`.
