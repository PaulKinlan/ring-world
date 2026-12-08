# 2026-12-08 perf(web,worldgen): overview inland-water streaming (#394)

Tool: Antigravity, model `auto` (swarm worker `worldgen-terrain`). Branch
`antigravity/perf-394-overview-inland-water` from `origin/main` `6b4c696`.

## Factual clarification

`apps/web/src/integration/worldgen-link.ts` runs inside the **render worker**
(`apps/web/src/workers/render.ts`), not the browser UI main thread. Previously, however,
it still performed `ringContext(s)` (1,088-sample `calibrateSeaOffset` + full
`provinceStyles` table allocation), eagerly materialized `overviewProvinceOrder(ctx, 0)`
(up to 46,746 province IDs on `orbital` plus ~3,895 throwaway 2-element column tuples),
unpacked every incoming `genWaterNetwork` buffer via `unpackNetwork(res.data)` (allocating
9 typed arrays, crossings, lake polygons, and feature objects only to discard all but
`flags`, `lakeIndex`, lake `flags`, `widthM`, and `levelM`), scanned entire overview bands
on every 2 s flush, and fixed ordering around `s = 0`.

Per Paul's accepted decision `docs/decisions/2026-12-08-overview-inland-water.md` ("Build
every network for the arch"), every province's network is still requested and stamped with
**bit-identical** results (including closed salty lakes and non-ephemeral through-rivers
in dry provinces — `dry` provinces are intentionally not skipped).

## Changes

- `packages/worldgen/src/context/ring-context.ts`: extracted and exported
  `provincePeriodSOf(spec)` so province column counts share a single source of truth.
- `packages/worldgen/src/water/network/pack.ts`: exported existing binary header/stride
  constants (`PACKED_NETWORK_HEADER_BYTES`, `PACKED_CROSSING_BYTES`, `PACKED_LAKE_BYTES`,
  `PACKED_LAKE_FLAGS_OFFSET`, `PACKED_FEATURE_BYTES`) and `packedNetworkLayout(n)`.
- `packages/worldgen/src/overview/inland-water.ts` + `packages/worldgen/src/index.ts`:
  - Added O(1), zero-allocation province indexing helpers: `overviewProvinceCount(spec)`,
    `overviewStartColumn(spec, sM)`, and `overviewProvinceAt(spec, startCol, index)`.
    Refactored `overviewProvinceOrder(ctx, sM)` to pre-allocate `new Array(total)` using
    the same helper.
  - Added `createOverviewInlandWaterForSpec(spec, width, height)`, reusing `ringKey(spec)`
    and lazily cached water material RGB bytes from `@arcward/content` without building a
    `RingContext`.
  - Added `addPackedNetworkToOverview(spec, w, buf)` to fold packed `genWaterNetwork`
    `ArrayBuffer`s straight into `coverM2` / `levelM` via `DataView` + zero-copy `flags`
    `Uint8Array` view, keeping the exact `RangeError` header/length checks of
    `unpackNetwork` and a single-texel fast path in shared `accumulateCellOverlap`.
  - Extended `applyInlandWater(w, band, dirtyRows?)` with an optional `[start, end)` row
    clamp to skip untouched overview bands and rows during periodic flushes.
- `apps/web/src/integration/worldgen-link.ts`:
  - Removed `ringContext`, `overviewProvinceOrder`, and `unpackNetwork` usage.
  - Iterates province IDs lazily via `overviewProvinceAt` around optional
    `opts.getFocusS()` (defaulting to `0` when omitted or non-finite).
  - Feeds arrived buffers into `addPackedNetworkToOverview` through a tiny FIFO bounded by
    `INLAND_WATER_SLICE_BUDGET_MS = 0.5` ms per render-worker drain slice (yielding via
    `setTimeout(..., 0)` if a burst exceeds budget), isolates malformed buffers with
    `obs.error` without stalling subsequent submissions, replaces `.filter()` on
    `inlandPending` with swap-pop `removeId`, and passes tracked `[dirtyR0, dirtyR1)` into
    `applyInlandWater`.
- `apps/web/src/workers/render.ts`: passed
  `getFocusS: () => (worker?.renderer ? absS(worker.renderer.view) : 0)`.
- `packages/worldgen/src/overview/inland-water.test.ts` &
  `apps/web/src/integration/worldgen-link.test.ts`: added tests for O(1)
  `overviewProvinceAt` parity (even and odd periods), `createOverviewInlandWaterForSpec`
  parity, **bit-for-bit** `addPackedNetworkToOverview` vs `unpackNetwork` +
  `addNetworkToOverview` parity across all 300 packed `presets.bishop` provinces (plus
  duplicate idempotency and truncated/bad-version `RangeError` checks), `dirtyRows`
  clamping, `getFocusS()` ordering, and continued pumping on malformed buffers.

## Measurements (`darwin-arm64`, Node `v25.3.0`, via Vite `ssrLoadModule`)

`ssrLoadModule` leaves cross-module constant imports uninlined in both compared paths.

### `startInland` setup (median of 11 runs)
- `bishop` (300 provinces, `4096×64`): `1.361 ms -> 0.232 ms` (**5.9×**)
- `tuned` (756 provinces, `8192×64`): `1.058 ms -> 0.502 ms` (**2.1×**)
- `small` (2,358 provinces, `4096×64`): `0.728 ms -> 0.182 ms` (**4.0×**)
- `great` (14,418 provinces, `16384×32`): `1.445 ms -> 0.343 ms` (**4.2×**)
- `orbital` (46,746 provinces, `8192×32`): `3.971 ms -> 0.261 ms` (**15.2×**)

### `bishop` 300 real packed provinces (`unpackNetwork` + `addNetworkToOverview` vs `addPackedNetworkToOverview`, median of 9 runs)
- `264.399 ms` (`881.3 µs/province`) -> `110.675 ms` (`368.9 µs/province`) (**2.4×**, zero intermediate typed arrays/objects)

### `applyInlandWater` periodic flush (`4096×64`, 4 bands, mean of 50 runs)
- Full scan: `0.346 ms` -> 4-row `dirtyRows`: `0.092 ms` (**3.8×**)

## Checks

- `biome check` across all 8 modified source/test files: PASS (0 errors, 0 warnings).
- `pnpm --filter @arcward/worldgen exec tsc --noEmit -p tsconfig.json`: PASS.
- `pnpm --filter @arcward/web exec tsc --noEmit -p tsconfig.json`: PASS.
- `pnpm --filter @arcward/web build`: PASS (`387 ms`).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/overview/inland-water.test.ts src/water/network/`: PASS (`4/4` files, `23/23` tests).
- `pnpm --filter @arcward/web exec vitest run --project node src/integration/worldgen-link.test.ts`: PASS (`1/1` file, `10/10` tests).
- Browser tests left to Linux CI `check` (no Mac GPU touched).

## Follow-up note

`genWaterNetwork` jobs themselves still cross the worker channel one province at a time
(4 in flight at priority `1e15`, strictly below every tile) because changing `GenJob` /
`GenResult` would be a separate `packages/core` `contract` PR; `unpackNetwork` CPU/GC
pressure and eager 46,746-province startup work are removed here with zero contract churn.

## Review round 2 (PR #421, `PRRT_kwDOWKvz287BPyPR`)

- Changed initial `drainInland()` scheduling on `waterNetwork` fulfillment in
  `apps/web/src/integration/worldgen-link.ts` from an inline call
  (`if (inlandDrainTimer === null) drainInland()`) to a deferred task
  (`inlandDrainTimer ??= setTimeout(drainInland, 0)`) so bursts of resolved promises
  coalesce in `inlandQueue` and share `INLAND_WATER_SLICE_BUDGET_MS` (`0.5 ms`) instead
  of resetting `t0` on every microtask.
- Updated fake-timer drainage in `apps/web/src/integration/worldgen-link.test.ts` and
  added a regression test asserting queued burst coalescing and per-slice yielding across
  `INLAND_WATER_IN_FLIGHT` completions when `performance.now()` exceeds
  `INLAND_WATER_SLICE_BUDGET_MS`.
- Checks: `biome check` (2/2, 0 err/warn), `@arcward/web` `tsc --noEmit`, `tools/check`,
  Vitest Node `src/integration/worldgen-link.test.ts` **1/1 (11/11, 129 ms)** PASS.
