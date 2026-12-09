# 2026-12-09 — Harden `@arcward/sim` digging, journal, and markings boundaries

- **Agent:** `[antigravity gemini-4-neon]` (swarm worker `@water-border`)
- **Branch:** `antigravity/fix-sim-digging-journal-markings-guards`
- **Scope:** `packages/sim/src/{digging/{edit-log,raycast,digging.test},journal/{log,journal.test},markings/{log,markings.test}}.ts`

## What changed

1. **`packages/sim/src/digging/edit-log.ts`**
   - Guarded nullish `op` / `op.centre` in `cloneOp()` (throws `RangeError` instead of crashing with `TypeError`).
   - Guarded degenerate `ctx.spec.circumferenceM`, `ctx.tilesAround0`, `nCs`, non-finite `normCentre`, and non-finite `side * side * side` in `captureAffectedBefore()`.
   - Guarded non-array `entries` and nullish/missing-`op` elements in `replayEdits()`.
   - Rejected `Array.isArray(snapshot)` cleanly with `RangeError` in `stageDigSnapshot()`.

2. **`packages/sim/src/digging/raycast.ts`**
   - Guarded nullish `ctx`, `ctx.spec`, `view`, and `view.pos` in `digRaycastView()`.
   - Validated finiteness of `safeCandidate`, `rawEnd`, `startPos`, `rawHit.distM`, `rawHit.pos`, `rawDig`, `rawPlace`, and `rawNormHit` so malformed raycast returns or extreme coordinates never propagate `NaN`/`Infinity` into anchors or hit results.

3. **`packages/sim/src/journal/log.ts`**
   - Guarded nullish `req` in `recordEntry()` (`{ ok: false, reason: 'invalid-kind' }`).
   - Guarded explicit `null` `filter` in `queryEntries()`.
   - Rejected `Array.isArray(raw)` in `importSnapshot()`.

4. **`packages/sim/src/markings/log.ts`**
   - Switched `distance3M()` and `distanceHorizM()` from `Math.sqrt(ds*ds + ...)` to overflow-safe `Math.hypot(...)`.
   - Guarded `markingCellKey()` against nullish/non-finite `pos` or degenerate `circumferenceM` (returns `'0:0'`).
   - Guarded nullish `record` in `computeWeathering()` (`0`), nullish `req`/`log`/`ctx`/`ctx.spec` and throwing/non-array `featureSource.featuresNear()` in `validateMarkingPlacement()`, nullish `spec` in `queryNearby()` (`[]`), `Array.isArray(raw)` in `importSnapshot()` (`false`), and non-array `ops` in `replayMarkingOps()`.

5. **Regression tests**
   - Added unit coverage in `packages/sim/src/digging/digging.test.ts`, `packages/sim/src/journal/journal.test.ts`, and `packages/sim/src/markings/markings.test.ts`.

## Verification

- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/sim typecheck` — PASS (`0` errors).
- `pnpm exec biome check packages/sim/src/digging packages/sim/src/journal packages/sim/src/markings` — PASS (`18` files, `0` issues).
- `pnpm --filter @arcward/sim exec vitest run --project node src/digging/digging.test.ts src/journal/journal.test.ts src/markings/markings.test.ts` — **3/3 files, 35/35 tests PASS** (`1.54 s`):
  - `digging.tick idle`: `0.03 us/tick` (budget `<= 10 us`)
  - `dig apply cold multi-chunk (r=3m across ts0=0)`: `0.07 ms`; `dig apply warm (r=2m)`: `0.19 ms` (budget `<= 2.5 ms`)
  - `field-journal`: `idle=0.017 us/tick`, `active(512)=0.111 us/tick` (budgets `< 5 us` / `< 50 us`)
  - `world-markings`: `idle=0.021 us/tick`, `active(256)=0.021 us/tick` (budgets `< 5 us` / `< 50 us`)
