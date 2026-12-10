# 2026-12-10 — `sim/echo-stones` Option B Glass-Bay Exclusion, Vacuum Helper, Overflow-Safe Wrapping & Cooldown/Provider Guards

- **Author:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-sim-echo-stones-optionb-hygiene-polish`
- **Scope:** `packages/sim/src/echo-stones/{option-b.ts,log.ts,state.ts,public.ts,echo-stones.test.ts}` + this log (`6` files, zero edits to `packages/core`, `packages/sim/src/index.ts`, `packages/sim/src/echo-stones/wasm/`, `apps/web/`, prior logs, or `pnpm-lock.yaml`).

## What Changed

1. **Pure leaf `packages/sim/src/echo-stones/option-b.ts` (`@arcward/core` only):**
   - Added `ECHO_STONE_OPTION_B_WINDOW_MARGIN = 0.04` and `ECHO_STONE_VACUUM_DENSITY_THRESHOLD = 0.005` (matching `@arcward/audio` acoustic silence threshold).
   - Added `resolveEchoStoneOptionBBandPairs(ring)` — normalizes defaulted `ends === 'caps' && generator === 'oneill-banded-v1'` (`3L+3W` -> `3` pairs), even `bands` (`6 -> 3`), odd `bands` (`3 -> 3`), Option A `bands < 2` (`0`), and open rings (`0`).
   - Added `isEchoStoneRingVacuum(ring)` for acoustic vacuum detection, overflow-safe `wrapEchoStoneAbsS`, zero-alloc `wrapEchoStonePosInto`, `normaliseEchoStonePosSafe`, `isEchoStonePosOnOptionBWindow`, and zero-alloc `snapEchoStonePosToLandStripInto`.
2. **Option B glass-bay exclusion, overflow-safe wrapping & cooldown/provider guards (`log.ts`, `state.ts`):**
   - Replaced `safeNormPos` internals with overflow-safe `normaliseEchoStonePosSafe` so huge safe-integer `ts0` values never lose sub-metre precision or overflow `f64` while keeping `wasm/` `0-ULP` parity 100% untouched.
   - `validateEchoStonePlacement` rejects Option B glass skylight bays / retaining-wall seam margins with `'out-of-bounds'` (preserving the existing `EchoStoneRejectReason` union for `apps/web/src/echo-stones/boot.ts` exhaustive `REJECT_MESSAGES`) BEFORE invoking `waterAt` / `featuresNear` (`0` wasted provider queries on glass).
   - Fixed permanent cooldown-bypass `NaN`-poisoning bug: `placeWorldEchoStone` only updates `rt.lastPlaceTick = world.tick` when `Number.isFinite(world.tick)`, and `validateEchoStonePlacement` rejects corrupt non-finite `lastPlaceTick` (`!== -Infinity`) as `'cooldown'`.
   - Wrapped `ctx.water.waterAt` (fail-closed `'in-water'`), `ctx.featureSource.featuresNear`, and `WORLDGEN_SOURCE.featuresNear` in `try / catch`; normalized `spawnAnchor` safely in `setWorldEchoStoneSpawnAnchor`; added nullish/array guards on `req`, `ctx`, `spec`, `computeEchoPatina`, `importSnapshot` ops, and `replayEchoStoneOps`.
   - `RingEchoStoneLog.queryNearby` filters out Option B glass-bay stones when `spec` carries Option B metadata while keeping the cached WASM scan fast path intact.
   - `RingEchoStoneLog.importSnapshot` adds an optional backwards-compatible `spec` parameter (wired by `importWorldEchoStoneSnapshot`) rejecting out-of-width and Option B glass-bay stones atomically without mutating live state.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/sim/src/echo-stones/`: **11 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/sim --project node src/echo-stones/`: **2/2 files, 14/14 PASS (`790 ms`)**
  - `wasm.test.ts` **4/4 PASS** (`0-ULP` `Object.is` parity, `scanResonanceBatch 1.75x`)
  - `echo-stones.test.ts` **10/10 PASS** (`idle = 0.017 us/tick` vs `5 us`, `active(24) = 0.018 us/tick` vs `50 us`)
- `./node_modules/.bin/vitest run --root apps/web --project node src/echo-stones/`: **3/3 files, 16/16 PASS (`1.15 s`)**
