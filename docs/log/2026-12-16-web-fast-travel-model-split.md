# Fast-Travel Model Modularization (`#6889`)

- **Date:** 2026-12-16
- **Issue:** `#6889` (`Refs #5374`)
- **Branch:** `antigravity/web-fast-travel-model-split-6889`

## Summary

Split `apps/web/src/fast-travel/model.ts` (previously `2,532` LOC on `tools/check/src/ratchets/god-files-allowlist.json`) into 9 focused, acyclic submodules under `apps/web/src/fast-travel/model/`, while keeping `apps/web/src/fast-travel/model.ts` as a thin barrel that re-exports every original runtime value, function, type, and interface unchanged.

Removed `"apps/web/src/fast-travel/model.ts": 2532` from `tools/check/src/ratchets/god-files-allowlist.json` with zero new allowlist entries added, and updated `tools/check/src/ip-hygiene.ts` 1-for-1 (`'apps/web/src/fast-travel/model.ts': 2` -> `'apps/web/src/fast-travel/model/curated-spots-a.ts': 1`, `'apps/web/src/fast-travel/model/types.ts': 1`) for the canonical generator ID.

## Module Layout

| File | LOC | Responsibility |
| --- | ---: | --- |
| `apps/web/src/fast-travel/model.ts` | 83 | Public re-export barrel preserving all 62 exports |
| `apps/web/src/fast-travel/model/types.ts` | 232 | Shared constants, category/generator metadata, arrival profiles, exported interfaces/types |
| `apps/web/src/fast-travel/model/geometry.ts` | 441 | Ring/cylinder strip wrapping, safe land-strip snapping, scenic terrain scan, swoop pose interpolation |
| `apps/web/src/fast-travel/model/oneill-arrivals.ts` | 224 | O'Neill arrival profile projection, ceiling-safe arrival guard, land-strip & axial vista shortcuts |
| `apps/web/src/fast-travel/model/bookmarks.ts` | 308 | Bookmark sanitization, bounded localStorage persistence, warp history, shareable URL builders |
| `apps/web/src/fast-travel/model/curated-spots-a.ts` | 416 | Curated generator spot entries (`ring-v1` through `karst-towers-v1`) |
| `apps/web/src/fast-travel/model/curated-spots-b.ts` | 414 | Curated generator spot entries (`braided-delta-v1` through `redwood-calderas-v1`) |
| `apps/web/src/fast-travel/model/curated-catalog.ts` | 167 | Combined `GENERATOR_CURATED_SPOTS` map and destination/catalog filter builders |
| `apps/web/src/fast-travel/model/import-parser.ts` | 282 | Address, URL, and coordinate token parser (`parseFastTravelImport`) |
| `apps/web/src/fast-travel/model/beacons.ts` | 178 | Live shelter beacon & transit relay destination builders |
| `apps/web/src/fast-travel/model/barrel.test.ts` | 95 | Barrel export-surface lock, `<= 600` LOC guard, and acyclic module DAG check |

## Checks & Measurements

- `pnpm exec biome check --write` on all touched files: passed
- `pnpm --filter @arcward/web exec tsc --noEmit`: passed (`0` errors)
- `pnpm --filter @arcward/web build`: passed (`3,373` modules transformed)
- `pnpm --filter @arcward/web test:node`: `481` test files passed (`2,934` tests passed, including `fast-travel/fast-travel.test.ts`, `fast-travel/model/barrel.test.ts`, and `bundle-budget.test.ts`)
- `env -u CI pnpm check --strict --browser=none` (Stage 1): passed on `cd4ec24aa` in `38 s` (`24/24` repo checks in `5.4 s`, `7/7` turbo tasks, `481/481` `@arcward/web:test:node` files / `2,936` tests, post-build `bundle-budget: passed`)
- Full `env -u CI pnpm check` (Stage 2, after merging `origin/main@4097fa9b3`): run on the PR head commit and recorded in the PR check comment
