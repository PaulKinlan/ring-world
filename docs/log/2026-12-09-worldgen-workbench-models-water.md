# Log — `feat(worldgen/workbench)`: Model Sites & Water Hydrology (`#2011`)

**Tool / Model:** Antigravity (`[antigravity gemini-flash-next]`)
**Branch / Issue:** `antigravity/feat-worldgen-workbench-models-water` · `Closes #2011` (`Refs #1133`)

## What Was Built

Upgraded `/wb/worldgen/` from `10` to `12` interactive workbenches (noting `transit.html` already existed from `#1385`) by adding Model Sites (`#1133`) and Water Hydrology & River Flow pages, card links in `packages/worldgen/workbench/index.html`, and pure deterministic unit coverage in `packages/worldgen/src/workbench-index.test.ts`.

### Files Added / Changed
- `packages/worldgen/workbench/models.ts` & `models.html` — pure deterministic `resolveModelRingSpec`, `sampleModelSector` (`modelSitesFor`, `settlementBeltAt`, `clusterChanceAt`, `baseHeightAt` backdrop, oriented `(dcos, dsin)` yaw vectors), `findDenseSettlementCenter`, `modelRuleSummary`, plus interactive UI (ring presets, class, condition override `pristine`/`weathered`/`failing`/`wrecked`, cell inspector, and live site table).
- `packages/worldgen/workbench/water.ts` & `water.html` — pure deterministic `resolveWaterRingSpec`, `sampleWaterOverviewStrip` (full-ring click-to-jump strip), `sampleWaterRegion` (`heightAt` + `createWater(ctx).waterAt` for sea/lake/river/stream/groundwater classification, depth shading, `dhypot` flow vectors), `findWetHydrologySpot`, plus interactive UI.
- `packages/worldgen/workbench/index.html` — added **Model Sites & Settlements** (`./models.html`) and **Water Hydrology & Flow** (`./water.html`) cards (`10 -> 12` cards).
- `packages/worldgen/src/workbench-index.test.ts` — verified `>= 12` sibling workbenches (`terrain.html`, `transit.html`, `models.html`, `water.html`) and directly exercised `sampleModelSector`, `findDenseSettlementCenter`, `sampleWaterOverviewStrip`, `findWetHydrologySpot`, and `sampleWaterRegion`.

## Checks

- `pnpm exec biome check packages/worldgen/workbench/ packages/worldgen/src/workbench-index.test.ts` — **PASS (`16` files)**
- `pnpm --filter @arcward/worldgen exec tsc --noEmit` — **PASS**
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/workbench-index.test.ts` — **PASS (`3/3` tests)**
- `pnpm --filter @arcward/worldgen exec vitest run --project node` — `62` passed / `1` pre-existing skipped (`src/overview/picture.test.ts`) / `1` pre-existing runner-factor relative timing flake (`src/caves/wasm.test.ts:268`: `ts` measured `runner=6.0 -> 0.247ms` vs `wasm` `runner=1.0 -> 0.375ms` even though raw `0.375ms < 1.216ms`); standalone `vitest --project node src/caves/wasm.test.ts` **PASS (`3/3`, `13.39x` speedup)**.
- `node tools/check/src/cli.ts` — **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm turbo run typecheck lint --affected` — **PASS (`6/6` tasks)**
- `pnpm --filter @arcward/web build` — **PASS (`1.96s`)**
