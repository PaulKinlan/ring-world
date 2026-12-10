# 2026-12-10 — `sim/markings` Option B Glass-Bay Exclusion, Overflow-Safe Wrapping, Prototype-ID & Replay Cap Hardening

- **Author:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-sim-markings-optionb-hygiene-polish`
- **Scope:** `packages/sim/src/markings/{option-b.ts,surface.ts,log.ts,state.ts,public.ts,markings.test.ts}` + this log (`7` files, zero edits to `packages/core`, `packages/sim/src/index.ts`, `apps/web/`, prior logs, or `pnpm-lock.yaml`).

## What Changed

1. **Pure leaf `packages/sim/src/markings/option-b.ts` (`@arcward/core` only):**
   - Added `MARKING_OPTION_B_WINDOW_MARGIN = 0.04` (matching `sim/gear`, `sim/cairns`, `sim/echo-stones`).
   - Added `resolveMarkingOptionBBandPairs(ring)` — normalizes defaulted `ends === 'caps' && generator === 'oneill-banded-v1'` (`3L+3W` -> `3` pairs), even `bands` (`6 -> 3`), odd `bands` (`3 -> 3`), Option A `bands < 2` (`0`), and open rings (`0`).
   - Added overflow-safe `wrapMarkingAbsS`, zero-alloc `wrapMarkingPosInto`, `normaliseMarkingPosSafe`, `isMarkingPosOnOptionBWindow`, and zero-alloc `snapMarkingPosToLandStripInto`.
2. **Option B glass-bay exclusion & raycast/gradient exception resilience (`surface.ts`, `log.ts`, `state.ts`):**
   - `sampleMarkingSurface` wraps hits via `normaliseMarkingPosSafe`, rejects O'Neill Option B glass skylight bays before density gradient / shelter probes, and wraps `digRaycastView` & `evalDensity` in `try / catch`.
   - `validateMarkingPlacement` rejects Option B glass bays / seam margins with `'out-of-bounds'` (preserving `MarkingRejectReason` for `apps/web/src/world-markings/boot.ts` exhaustive `REJECT_MESSAGES`) BEFORE invoking `featuresNear` (`0` wasted queries on glass).
   - `RingMarkingLog.queryNearby` widens `spec` with optional Option B fields, guards `!spec`, normalizes `origin` safely, and skips markings lying on Option B glass skylight bays.
   - `RingMarkingLog.importSnapshot` adds an optional backwards-compatible 4th `spec` param (wired in `importWorldMarkingSnapshot`) atomically rejecting snapshots smuggling Option B glass-bay markings.
3. **Prototype-ID, array, provider, cooldown & replay-cap hardening (`log.ts`, `state.ts`):**
   - Added `isValidMarkingId` rejecting `'__proto__'`, `'constructor'`, `'prototype'`, empty/whitespace-only, and `> 64`-char IDs across `applyStamp`, `importSnapshot`, and `replayMarkingOps`, plus `Array.isArray` rejection on snapshot `markings` / `ops` and replay `ops`.
   - Enforced `MAX_MARKINGS_PER_RING` (256) and `MAX_MARKINGS_PER_CELL` (32) inside `replayMarkingOps` on newly added IDs so replayed logs always produce importable snapshots.
   - Wrapped `ctx.featureSource.featuresNear` & `WORLDGEN_SOURCE.featuresNear` in `try / catch`; guarded `Number.isFinite(world.tick)` before updating `rt.lastPlaceTick`; normalized `playerPos`, `spawnAnchor`, and `feature.pos` via `normaliseMarkingPosSafe`; guarded nullish `record` in `computeWeathering`.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/sim/src/markings/`: **9 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/sim --project node src/markings/`: **1/1 file, 8/8 PASS (`1.06 s`)**
  - CPU budgets (Rule 9): `idle = 0.023 us/tick` (budget `5 us`, factor `1.00`), `active(256) = 0.022 us/tick` (budget `50 us`, factor `1.00`)
- `./node_modules/.bin/vitest run --root apps/web --project node src/world-markings/`: **3/3 files, 16/16 PASS (`1.28 s`)**
