# 2026-12-10 — `sim/artifacts` Option B Glass-Bay Exclusion & Bottle Beaching, Vacuum Chime Silence, Overflow-Safe Wrapping & Provider/Cooldown Guards

- **Author:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-sim-artifacts-optionb-vacuum-hygiene-polish`
- **Scope:** `packages/sim/src/artifacts/{option-b.ts,advect.ts,log.ts,state.ts,public.ts,artifacts.test.ts}` + this log (`7` files, zero edits to `packages/core`, `packages/sim/src/index.ts`, `packages/sim/src/artifacts/wasm/`, `apps/web/`, prior logs, or `pnpm-lock.yaml`).

## What Changed

1. **Pure leaf `packages/sim/src/artifacts/option-b.ts` (`@arcward/core` only):**
   - Added `ARTIFACT_OPTION_B_WINDOW_MARGIN = 0.04` and `ARTIFACT_VACUUM_DENSITY_THRESHOLD = 0.005` (matching `@arcward/audio` & `sim/echo-stones`).
   - Added `resolveArtifactOptionBBandPairs(ring)` — normalizes defaulted `ends === 'caps' && generator === 'oneill-banded-v1'` (`3L+3W` -> `3` pairs), even `bands` (`6 -> 3`), odd `bands` (`3 -> 3`), Option A `bands < 2` (`0`), and open rings (`0`).
   - Added `isArtifactRingVacuum(ring)`, overflow-safe `wrapArtifactAbsS`, zero-alloc `wrapArtifactPosInto`, `normaliseArtifactPosSafe`, `isArtifactPosOnOptionBWindow`, and zero-alloc `snapArtifactPosToLandStripInto`.
2. **Option B glass-bay bottle beaching & water exception isolation (`advect.ts`):**
   - `stepRiverBottle` cleanly beaches drifting bottles that reach an O'Neill Option B glass skylight bay (`0` `waterAt` calls on glass), isolates throwing `water.waterAt` calls via `safeWaterAt`, and guards nullish `bottle`/`spec`/`water`.
3. **Option B placement exclusion, airless vacuum chime silence, overflow-safe wrapping & cooldown/provider guards (`log.ts`, `state.ts`):**
   - `validateCommonPlacement` rejects both bottle and chime placement over Option B glass skylight bays / retaining-wall seam margins with `'out-of-bounds'` (preserving `ArtifactRejectReason` for `apps/web/src/artifacts/boot.ts` exhaustive `REJECT_MESSAGES`) BEFORE invoking `waterAt` / `featuresNear` (`0` wasted queries on glass).
   - `queryAudibleChimes` honestly returns `[]` on airless vacuum rings (`density <= 0.005`) and filters Option B glass-bay chimes; `queryVisible` filters Option B glass-bay artifacts while keeping the cached WASM spatial fast path intact (`0-ULP` parity preserved).
   - Fixed permanent cooldown-bypass `NaN`-poisoning bug: `placeWorldBottle` and `placeWorldChime` only write `rt.lastPlaceTick = world.tick` when `Number.isFinite(world.tick)`, and `validateCommonPlacement` rejects corrupt non-finite `lastPlaceTick` (`!== -Infinity`) as `'cooldown'`.
   - Wrapped `ctx.water.waterAt` (fail-closed `'not-in-water'` / `'in-water'`), `ctx.featureSource.featuresNear`, and `WORLDGEN_SOURCE.featuresNear` in `try / catch`; normalized `playerPos`, `spawnAnchor`, and `feature.pos` via `normaliseArtifactPosSafe`; added optional backwards-compatible 3rd `spec` arg to `importSnapshot` (wired by `importWorldArtifactSnapshot`) atomically rejecting out-of-width and Option B glass-bay bottles/chimes; added nullish guards across `req`, `ctx`, `spec`, `computeArtifactPatina`, `computeChimeSeed`, and `RingArtifactLog.replay`.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/sim/src/artifacts/`: **12 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/sim --project node src/artifacts/`: **2/2 files, 16/16 PASS (`842 ms`)**
  - `wasm.test.ts` **4/4 PASS** (`0-ULP` parity, `advectBatch 3.38x`, `scanAudibleBatch 2.45x`)
  - `artifacts.test.ts` **12/12 PASS** (`idle = 0.108 us/tick` vs `5 us`, `active(32) = 11.62 us/tick` vs `100 us`)
- `./node_modules/.bin/vitest run --root apps/web --project node src/artifacts/`: **2/2 files, 8/8 PASS (`1.17 s`)**
