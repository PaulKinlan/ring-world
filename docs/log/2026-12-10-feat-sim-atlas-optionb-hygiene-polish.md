# 2026-12-10 — `sim/atlas`: Option B Glass-Bay Filtering, Waypoint Land-Strip Snapping, Overflow-Safe Wrap & Hygiene Polish

- **Agent / Model:** `m2-craft` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-sim-atlas-optionb-hygiene-polish`
- **Refs:** `#542`, `#2219`

## What changed

Strictly inside `packages/sim/src/atlas/**` (zero edits to `packages/core`, `packages/sim/src/index.ts`, `snap.ts`, `.wat`/`.wasm` binaries, or other packages):

1. **Pure `@arcward/core`-only Option B & overflow-safe leaf ([`packages/sim/src/atlas/option-b.ts`](../../packages/sim/src/atlas/option-b.ts)):**
   - Added `ATLAS_OPTION_B_WINDOW_MARGIN = 0.04`, `resolveAtlasOptionBBandPairs`, overflow-safe `wrapAtlasAbsS`, zero-allocation `wrapAtlasPosInto`, `normaliseAtlasPosSafe`, `isAtlasPosOnOptionBWindow`, and zero-allocation `snapAtlasPosToLandStripInto`.
   - Handles even `bands: 6 -> 3`, odd `bands: 3 -> 3`, omitted/`NaN` `bands` on `ends: 'caps'` + `generator: 'oneill-banded-v1'` -> `3`, and returns `0` on open Ringworlds and explicit Option A (`bands < 2`).
2. **Atlas state & snapshot hygiene ([`packages/sim/src/atlas/atlas.ts`](../../packages/sim/src/atlas/atlas.ts)):**
   - Hardened `sanitizeLabel` to strip C0/DEL control bytes (`< 0x20` / `0x7f`) and cap labels at `MAX_WAYPOINT_LABEL_LEN = 128`.
   - Hardened `loadSnapshot(snapshot, standingSectorKey, spec?)` to reject `Array.isArray` payloads (`snapshot`, `entries`, `waypoints`) and, when given an optional `RingSpec`, filter out entries and waypoints located over Option B transparent glass bays.
3. **Runtime discovery, survey snapping & waypoint placement ([`packages/sim/src/atlas/state.ts`](../../packages/sim/src/atlas/state.ts)):**
   - Re-exported Option B helpers from `./option-b.ts`.
   - Wrapped default `WORLDGEN_SOURCE.featuresNear` in `try/catch` and hardened `featureRefFor` against nullish `spec` / `feature?.pos`.
   - Filtered Option B glass-bay features out of both `stepAtlas` arrival discovery (`rt.cellFeatures`) and `collectSurveyCandidates` survey ray snapping, leaving `snap.ts` and the WAT/WASM kernels untouched for `0-ULP` parity.
   - Wrapped `pos` once per tick into zero-alloc `stepPosScratch` via `wrapAtlasPosInto` and normalized survey origins/ray samples via `normaliseAtlasPosSafe` / `wrapAtlasPosInto` so large safe-integer `ts0` never loses sub-metre precision.
   - Updated `handleLoadAtlas` to pass `world.ring` into `atlas.loadSnapshot` and `handleSetWaypoint` to snap Option B glass-bay targets onto safe solid land strips (`ATLAS_OPTION_B_WINDOW_MARGIN`).
4. **Regression tests ([`packages/sim/src/atlas/atlas.test.ts`](../../packages/sim/src/atlas/atlas.test.ts)):**
   - Added Option B band-pair normalization, glass-bay exclusion in arrival discovery & survey snapping, safe land-strip waypoint snapping, C0/DEL control-char & length sanitization, `Array.isArray` snapshot rejection, huge safe-integer `ts0` wrap accuracy, and malformed `featureRefFor` coverage.

## Verification & measurements

- `./node_modules/.bin/biome check packages/sim/src/atlas/`: **0 errors, 0 warnings** (`10 files`).
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit`: **0 errors**.
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit`: **0 errors**.
- `./node_modules/.bin/vitest run --root packages/sim --project node src/atlas/`: **22/22 PASS** (`atlas.test.ts` 17/17 + `wasm.test.ts` 5/5 `0-ULP` parity):
  - `sim-atlas tick`: **`0.0193 ms/tick`** (`budget 0.1 ms`).
  - `512-feature cached arrival scan`: **`WASM=0.987 us vs TS=2.418 us (2.45x)`**.
  - `60Hz stepAtlas (512 cached features)`: **`WASM=19.233 us vs TS=19.610 us (1.02x)`**.
  - `512-candidate snapFeaturesOnRayBatch`: **`WASM=2.166 us vs TS=5.886 us (2.72x)`**.
- `./node_modules/.bin/vitest run --root apps/web --project node src/atlas-store/ src/ring-atlas/`: **12/12 PASS**.
- `node tools/check/src/cli.ts`: **17/17 PASS**.
