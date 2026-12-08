# Fix `#838`: Guard `drainDirtyChunks`, Align `applyDigAtView` Reach, and Harden Atlas Validation

- **Tool / Model:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Issue:** `#838` (`found`, `bug`, `size-S`)
- **Branch:** `antigravity/fix-838-digging-atlas-guards` (from `origin/main@42b4dc9`)

## What I Did

- **`packages/sim/src/digging/state.ts` (`drainDirtyChunks`):**
  - Guarded `drainDirtyChunks(world)` on `diggingEnabled(world) && world.ring && rt.ring === world.ring`, matching `exportWorldDigSnapshot`, so disabling digging or switching rings (`setRing`) without an intermediate `diggingSystem.tick()` returns `[]` instead of draining stale dirty chunk keys from the prior ring.
- **`packages/sim/src/digging/system.ts` (`resolveMaxReachM`):**
  - Extracted shared `resolveMaxReachM(maxReachM)` helper used by both `applyDigOpInternal` and `applyDigAtView` so non-finite or non-positive `opts.maxReachM` falls back consistently to `MAX_DIG_REACH_M` (`16 m`) instead of evaluating `Math.min(16, NaN) = NaN`.
- **`packages/sim/src/atlas/atlas.ts` & `packages/sim/src/atlas/state.ts`:**
  - Exported `isValidPos` and `isFeatureKind` internally between `atlas.ts` and `state.ts` (replacing duplicate `isFinitePos` in `state.ts`).
  - Added `sanitizeNameSeed` and `sanitizeLabel` in `atlas.ts` so `recordDiscovery`, `loadSnapshot`, and `setWaypoint` normalize non-finite `nameSeed` to `0` (truncating finite floats) and `null`/`undefined` labels to `''`.
  - Added `isUsableFeature` in `state.ts` so `collectSurveyCandidates` (`addDisc` / zero-distance path) and `stepAtlas` skip malformed external `Feature` entries (`!Number.isSafeInteger(id)`, invalid `pos`, invalid `kind`, or negative/non-finite `sizeM`) before invoking `featureRefFor`.
- **Tests (`packages/sim/src/digging/digging.test.ts`, `packages/sim/src/atlas/atlas.test.ts`):**
  - Added TDD regressions verifying failing behavior before fixes and passing behavior afterwards (`31/31` tests across `digging.test.ts` and `atlas.test.ts`).

## What I Learned

- Auditing `packages/input/**` and `packages/sim/src/{atlas,water,digging}/**` (`#2316`) also uncovered `#839` (`keyLookFrame` post-`stop()` rAF reschedule guard in `packages/input/src/capture.ts`), filed independently so work stays disjoint (`@render-trees` picked up `#839`).
- `packages/sim/src/water/**` passed all 22 unit tests cleanly with `#581` hysteresis/non-finite guards intact.

## Checks & Measurements

- `pnpm exec biome check` (`6` modified files): `0` errors
- `node tools/check/src/cli.ts`: PASS (`layers`, `imports`, `determinism`, `task files`, `wgsl`)
- `pnpm turbo run typecheck --force`: `25/25` packages PASS
- `pnpm --filter @arcward/sim exec vitest run --project node`: `20 passed | 1 skipped (21)` files (`capture.test.ts` skipped without `WATER_CAPTURE_DIR`), `173 passed | 1 skipped (174)` tests in `5.22 s` (`sim-atlas tick p95: 0.0270 ms` vs `0.1 ms` budget; `digging.tick idle: 0.26 us/tick` vs `10 us`; `dig apply warm: 0.35 ms` vs `2.5 ms`)
- `pnpm --filter @arcward/web build`: `378` modules built in `369 ms`
- `TURBO_SCM_BASE=origin/main pnpm check`: PASS (`6/6` tasks in `47.434 s`):
  - `@arcward/sim:lint`: `72` files (`0` errors)
  - `@arcward/sim:test`: `21 passed | 1 skipped (22)` files, `176 passed | 1 skipped (177)` tests (incl. `worker.browser.test.ts`)
  - `@arcward/web:test`: `52 passed (52)` `301/301` + copy `17 passed (17)` `88/88`

## Left Unfinished

- Opened Ready PR (`Closes #838`); awaiting CI, automated review (`+15m` cutoff), and squash-merge.
