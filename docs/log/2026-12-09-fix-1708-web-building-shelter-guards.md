# 2026-12-09 — Fix #1708: `apps/web/src/building` multi-anchor enclosed shelter scan, monotonic part IDs, non-finite pos guards, and hardened `sanitizeBuildingRecord`

- **Agent:** `[antigravity gemini-4-neon]` (swarm worker `markings-ui`)
- **Issue:** #1708
- **Branch:** `antigravity/fix-1708-web-building-shelter-guards`

## What changed

1. **Multi-anchor `computeEnclosedShelter()` (`apps/web/src/building/boot.ts`):**
   - Evaluated every `shelter-beacon` / `roof-slate` / `stone-wall` candidate anchor instead of stopping at the first beacon/wall, returning the best qualifying enclosed shelter (or best partial cluster) so a stray distant part can never mask a complete shelter elsewhere.
2. **Monotonic part IDs (`apps/web/src/building/boot.ts`):**
   - Tracked `nextPartId` initialized from loaded parts in `loadForRing()`, preventing duplicate ID collisions after `removeNearest()`.
3. **Non-finite `pos` / `circumferenceM` guards (`apps/web/src/building/boot.ts`):**
   - Added `isFinitePos()` checks to `placePartAt()` and `removeNearest()` (plus finite `circumferenceM > 0`), and sanitized `ts0`/`s` in `snapBuildingPos(..., false)`.
4. **Hardened `sanitizeBuildingRecord()` (`apps/web/src/building/store.ts`):**
   - Rejected `id >= Number.MAX_SAFE_INTEGER`, deduplicated colliding IDs across loaded records, and scanned all saved entries until `BUILDING_MAX_PARTS` valid parts are collected.
5. **Regression tests (`apps/web/src/building/boot.test.ts`):**
   - Added tests covering distant stray beacon + real shelter enclosure detection, non-finite `placePartAt()` rejection, monotonic unique IDs across removals, and `sanitizeBuildingRecord()` deduplication / `MAX_SAFE_INTEGER` replacement.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `./node_modules/.bin/tsc --noEmit -p apps/web/tsconfig.json` & `tsconfig.node.json`: PASS.
- `./node_modules/.bin/biome check apps/web/src/building`: PASS (`5` files, `0` issues).
- `./node_modules/.bin/vite build apps/web`: PASS (`691 ms`).
- Node Vitest `src/building/boot.test.ts` + `src/flags/building.test.ts`: PASS (`2/2` files, `10/10` tests; `packNow(512) = 0.0189 ms/call` vs `0.25 ms`, `computeBuildingAcoustics(512) = 0.0039 ms/call` vs `0.25 ms`).
