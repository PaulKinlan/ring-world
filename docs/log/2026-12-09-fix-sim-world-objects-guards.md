# 2026-12-09 — Harden `@arcward/sim` artifacts, cairns, echo-stones, and building world-object modules

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/fix-sim-world-objects-guards`
- **Scope:** Strictly inside `packages/sim/src/{artifacts/{advect.ts,log.ts,state.ts,artifacts.test.ts},cairns/{log.ts,state.ts,cairns.test.ts},echo-stones/{log.ts,state.ts,echo-stones.test.ts},building/{log.ts,system.ts,building.test.ts}}`

## What changed

1. **Physical artifacts (`packages/sim/src/artifacts/`):**
   - `advect.ts`: guarded nullish `bottle`/`bottle.pos`/`spec`/`water` and isolated throwing `water.waterAt()` calls in `stepRiverBottle()`.
   - `log.ts`: guarded nullish `rec`/`rec.id`/`rec.pos`/`artifact` in `computeChimeSeed()` and `computeArtifactPatina()`; fixed backward-tick cooldown lockout (`tick >= last && tick - last < ARTIFACT_COOLDOWN_TICKS`), guarded nullish `log`/`req`/`ctx`/`ctx.spec`, isolated throwing/non-array `waterAt()` and `featuresNear()`, and replaced `ds*ds + du*du` with overflow-safe `Math.hypot()` in `validateCommonPlacement()`/`validateBottlePlacement()`/`validateChimePlacement()`; guarded non-array `ops` in `RingArtifactLog.replay()`.
   - `state.ts`: guarded nullish `world`/`world.flags` in `artifactsEnabled()`.
2. **Signal cairns & Resonance echo-stones (`packages/sim/src/{cairns,echo-stones}/`):**
   - `log.ts`: guarded nullish `cairn`/`stone` in patina helpers; fixed backward-tick cooldown lockout, guarded nullish `log`/`req`/`ctx`/`ctx.spec`, isolated throwing/non-array `waterAt()`/`featuresNear()`, and replaced squared-distance protected-zone checks with overflow-safe `Math.hypot()`; guarded non-array `ops` in `replayCairnOps()` and `replayEchoStoneOps()`.
   - `state.ts`: guarded nullish `world`/`world.flags` in `cairnsEnabled()`/`echoStonesEnabled()`; replaced `ds*ds + du*du + dh*dh` with `Math.hypot(ds, du, dh) <= CAIRN_RECHARGE_RADIUS_M` in `stepCairns()`.
3. **Modular building (`packages/sim/src/building/`):**
   - `log.ts`: guarded nullish/non-finite `pos` in `snapBuildingGridPos()`; required `Math.trunc(capacity) >= 1` in `createBuildingInstanceBuffer()` (closing `0.5 -> 0` length arrays); isolated throwing `ground.heightAt()` in `approxTerrainSlopeRad()`/`place()`; guarded nullish `req`/`ring` in `place()`, nullish/non-array `parts`/`out` and overflow-safe `Math.hypot()` in `evaluateEnclosedShelterInto()`, and rejected `Array.isArray(raw)` in `importSnapshot()`.
   - `system.ts`: guarded nullish `world`/`world.flags` in `buildingEnabled()`.

## Checks & measurements

- `node tools/check/src/cli.ts`: **PASS**
- `tsc -p packages/sim/tsconfig.json --noEmit`: **PASS**
- `biome check` across all 13 touched `.ts` files: **0 issues**
- Node Vitest (`packages/sim`, `--project node`): `src/{artifacts/artifacts,cairns/cairns,echo-stones/echo-stones,building/building}.test.ts` **4/4 files, 35/35 tests PASS** (`2.76 s`; `sim-building = 0.00003 ms/call`, `echo-stones active(24) = 0.019 us/tick`, `cairns active(80) = 3.25 us/tick`, `artifacts active(32) = 9.67 us/tick`)
