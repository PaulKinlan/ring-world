# 2026-12-08 — Fix #681: Persist and validate `AtlasSnapshot.visitedSectors` across reloads

**Tool / model:** `[antigravity gemini-4-neon]` (`@water-border` swarm worker)
**Issue:** #681 (follow-up to merged contract #542 / PR #557)
**Branch:** `antigravity/fix-681-atlas-visited-sectors`

## What I did

Wired the merged `@arcward/core` contract (`AtlasSnapshot.visitedSectors?: string[]`, `sectorKey`, `parseSectorKey`) into both `@arcward/sim` and `@arcward/web`:

1. **`packages/sim/src/atlas/atlas.ts`:**
   - Used `sectorKey(i, j)` from `@arcward/core` in `RingAtlas.visitSector`.
   - Updated `RingAtlas.loadSnapshot(snapshot, standingSectorKey)` to restore every `parseSectorKey`-validated key from `snapshot.visitedSectors` when present, while preserving the legacy `ATLAS_VERSION = 1` fallback heuristic (standing sector + `'arrived'` entry sectors up to `sectorsVisited`) when `visitedSectors` is absent.
   - Kept `this.#baseSectorsVisited = Math.max(0, count - this.#visitedSectors.size)` so progress is never lost on legacy or partial snapshots.
   - Emitted `visitedSectors: [...this.#visitedSectors]` in `RingAtlas.snapshot()`.
2. **`packages/sim/src/atlas/state.ts`:**
   - Updated `handleLoadAtlas` to format `standingKey` with `sectorKey(i, j)` (guarded by `Number.isSafeInteger`).
3. **`apps/web/src/atlas-store/validate.ts`:**
   - Validated `snapshot.visitedSectors` in `validateAtlasRecord` (optional; when present must be an array of canonical `parseSectorKey`-valid strings, checked in the same time-sliced chunk loop as `entries` and `waypoints`, rejecting with `'invalid-snapshot'` without leaking keys in `obs.event`).
   - Rejected non-array `snapshot.visitedSectors` in `readRingSummary`.
4. **Tests:**
   - Updated legacy snapshot equality assertions and added regression tests in `packages/sim/src/atlas/atlas.test.ts` proving empty visited sectors survive reload without inflating `sectorsVisited` on revisit and invalid/non-canonical keys are ignored.
   - Added Chromium IndexedDB regression tests in `apps/web/src/atlas-store/store.browser.test.ts` covering `visitedSectors` round-trip, legacy `ATLAS_VERSION = 1` compatibility, and corrupt `visitedSectors` rejection.

## Checks & measurements

- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `./node_modules/.bin/biome check packages/sim/src/atlas apps/web/src/atlas-store`: passed (0 errors across 10 files).
- `./node_modules/.bin/tsc --noEmit -p packages/sim/tsconfig.json`: passed.
- `./node_modules/.bin/tsc --noEmit -p apps/web/tsconfig.json`: passed.
- `pnpm --filter @arcward/sim exec vitest run --project node src/atlas/atlas.test.ts`: 13/13 passed (`sim-atlas tick p95: 0.0761 ms`, budget `0.1 ms`).
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/atlas-store/store.browser.test.ts`: 8/8 passed (`atlas-store 10,000-entry load elapsed=8.31 ms`, budget `50 ms`).
