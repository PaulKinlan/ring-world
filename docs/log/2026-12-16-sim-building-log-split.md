# 2026-12-16: Modularize `packages/sim/src/building/log.ts` (#7041)

- **Task / Issue:** `#7041` (Refs `#5374`)
- **Branch:** `antigravity/sim-building-log-split-7041`
- **Base `origin/main`:** `37f58589c` (branched from `cb94a7156`, merged `origin/main@37f58589c`)

## What changed

Split `packages/sim/src/building/log.ts` (`1,119` LOC) into cohesive, strictly acyclic `<= 600` LOC submodules while preserving 100% of value/type exports, deterministic grid snapping, snapshot import/replay validation, and zero-allocation SoA sync:

- `packages/sim/src/building/log-shared.ts` (`333` LOC): author sanitization (`sanitizeBuildingAuthor`, `sanitizeBuildingAuthorKind`), ring-pos validation, angle/scale clamps (`wrapRad`, `clampBuildingScale`), `snapBuildingGridPos`, `createBuildingInstanceBuffer`, `evaluateEnclosedShelterInto`, `tilesForCircumference`, record/op cloning & replay application, and terrain height/slope helpers.
- `packages/sim/src/building/log-snapshot.ts` (`401` LOC): `buildBuildingSnapshot`, bounded fail-closed snapshot import validation (`validateBuildingSnapshotImport`), and deterministic `replayBuildingOps`.
- `packages/sim/src/building/log.ts` (`463` LOC): `RingBuildingLog` class (`place`, `clear`, `remove`, `rollbackByAuthor`, `syncToBuffer`, `exportSnapshot`, `importSnapshot`) plus pass-through re-exports matching the full pre-split export surface (`8/8` value exports).
- `packages/sim/src/building/log-split.test.ts` (`83` LOC): locks exact export parity against `public.ts`, `<= 600` LOC per non-test module, and strictly acyclic relative import DAG.
- `tools/check/src/ratchets/god-files-allowlist.json`: removed `"packages/sim/src/building/log.ts": 1119` (`-1,119` cap LOC).

## Checks & measurements

- `pnpm --filter @arcward/sim exec vitest run src/building/`: `4/4` test files (`17/17` tests) passed (`tick(64 parts) normalised=0.00003 ms/call <= 0.2 ms`).
- Stage-1 (`ca708232f`, `origin/main@cb94a7156`): `pnpm check passed on ca708232f in 15 s` (`env -u CI pnpm check --strict --browser=none`, `repo checks` `24/24` in `4.2 s`, `@arcward/sim:test:node` `124 passed | 1 skipped (125)` / `953 passed | 1 skipped (954)`, `@arcward/tool-check:test:node` `33/33` / `241/241`, `@arcward/collector:test:node` `89/89` / `638/638`, `@arcward/web:test:node` `495/495` / `2,969/2,969`, `bundle-budget: passed`, `0` Chromium).
- Stage-2 (`6cc5004c0`, `origin/main@37f58589c`): `pnpm check passed on 6cc5004c0 in 84 s` (`repo checks` `24/24` in `4.4 s`, `Tasks: 14/14` in `73.9 s`, `@arcward/sim:test:node` `126 passed | 1 skipped (127)` / `962 passed | 1 skipped (963)`, `@arcward/web:test:node` `497/497` / `2,973/2,973`, `bundle-budget: passed`, `@arcward/sim:test:browser` `1 passed (1)` / `3 passed (3)` in `4.9 s`).
