# 2026-12-16: Modularize `packages/sim/src/building/log.ts` (#7041)

- **Task / Issue:** `#7041` (Refs `#5374`)
- **Branch:** `antigravity/sim-building-log-split-7041`
- **Base `origin/main`:** `cb94a7156`

## What changed

Split `packages/sim/src/building/log.ts` (`1,119` LOC) into cohesive, strictly acyclic `<= 600` LOC submodules while preserving 100% of value/type exports, deterministic grid snapping, snapshot import/replay validation, and zero-allocation SoA sync:

- `packages/sim/src/building/log-shared.ts` (`333` LOC): author sanitization (`sanitizeBuildingAuthor`, `sanitizeBuildingAuthorKind`), ring-pos validation, angle/scale clamps (`wrapRad`, `clampBuildingScale`), `snapBuildingGridPos`, `createBuildingInstanceBuffer`, `evaluateEnclosedShelterInto`, `tilesForCircumference`, record/op cloning & replay application, and terrain height/slope helpers.
- `packages/sim/src/building/log-snapshot.ts` (`401` LOC): `buildBuildingSnapshot`, bounded fail-closed snapshot import validation (`validateBuildingSnapshotImport`), and deterministic `replayBuildingOps`.
- `packages/sim/src/building/log.ts` (`463` LOC): `RingBuildingLog` class (`place`, `clear`, `remove`, `rollbackByAuthor`, `syncToBuffer`, `exportSnapshot`, `importSnapshot`) plus pass-through re-exports matching the full pre-split export surface (`8/8` value exports).
- `packages/sim/src/building/log-split.test.ts` (`83` LOC): locks exact export parity against `public.ts`, `<= 600` LOC per non-test module, and strictly acyclic relative import DAG.
- `tools/check/src/ratchets/god-files-allowlist.json`: removed `"packages/sim/src/building/log.ts": 1119` (`-1,119` cap LOC).

## Checks & measurements

- `pnpm --filter @arcward/sim exec vitest run src/building/`: `4/4` test files (`17/17` tests) passed (`tick(64 parts) normalised=0.00003 ms/call <= 0.2 ms`).
- Stage-1: pending `env -u CI pnpm check --strict --browser=none`.
