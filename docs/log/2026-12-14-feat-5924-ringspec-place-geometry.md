# 2026-12-14: Consolidate Address-to-Place & Sector Grid Geometry into `@arcward/ringspec` (`#5924`)

## Summary
- Moved canonical sector grid & address-to-place geometry (`SECTOR_I_LIMIT`, `SECTOR_J_LIMIT`, `sectorCounts`, `isValidSectorIndex`, `placeFromAddress`, `sectorOffsetAt`, `sectorOf`, `wrapRingAbsS`, `Place`, and sector/codec types) into `@arcward/ringspec` (`packages/ringspec/src/key.ts`, exported via `packages/ringspec/src/index.ts`) without adding cross-package dependencies or touching `pnpm-lock.yaml`.
- Updated `apps/web/src/world.ts` to re-export `sectorCounts` / `Place` and bind `placeFromAddress` / `sectorOf` cleanly to `@arcward/address` (`decodeSector` / `encodeSector`) while delegating all sector geometry, `wrapRingAbsS`, and coordinate clamping to `@arcward/ringspec`.
- Updated `packages/sim/src/atlas/state.ts` (`activeAtlas` and `stepAtlas`) to use `@arcward/ringspec` `sectorCounts` and `sectorOffsetAt` instead of re-deriving `alongCount`, `maxAbsJ`, `i`, and `j` locally.
- Updated `apps/collector/src/day-atlas/ring.ts` (`validateSectorForRing`) to validate sectors via `@arcward/ringspec` `isValidSectorIndex` rather than `@arcward/worldgen` `sectorBoundsFor`, and added a parity test in `apps/collector/src/day-atlas/day-atlas.test.ts` verifying agreement with `sectorBoundsFor` across all presets and narrow rings.
- Follow-up note: `tools/gen-release/src/record.ts` (`placeOf` mirror) cleanup remains deferred until `PR #5916` lands so both PRs stay zero-overlap.

## Checks & Measurements
- Pre-commit targeted verification:
  - `node --experimental-strip-types tools/check/src/cli.ts`: `23/23` repo checks passed.
  - `@arcward/ringspec` (`--project node`): `5/5` files (`37/37` tests) passed.
  - `@arcward/sim` `src/atlas/atlas.test.ts` (`--project node`): `17/17` passed (`0.0177 ms/tick`, budget `0.1 ms`).
  - `@arcward/collector` `src/day-atlas/day-atlas.test.ts`: `11/11` passed.
  - `@arcward/web` (`src/world.test.ts`, `src/skeleton/bundle-diet.test.ts`, `src/integration/explore-api.test.ts`): `3/3` files (`23/23` tests) passed.
- Running full off-GPU `env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` on committed head.
