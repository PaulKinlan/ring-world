# 2026-12-09 — Defensive Hardening of `@arcward/sim` `atlas`, `presence`, `clock`, `digging`, and `fly`

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/fix-sim-atlas-presence-clock-digging-fly-guards`
- **Scope:** Standalone defensive hardening and edge-case regression coverage inside `packages/sim/src/{atlas,presence,clock,digging,fly}/` (`0` edits to `packages/sim/src/index.ts`, `public.ts`, `packages/core`, `.github/workflows/**`, or `pnpm-lock.yaml`).

## What changed

- **`packages/sim/src/clock/{clock,clock.test}.ts`:** Added non-object object guards to `setTimeScale`, `setTime`, and `advanceClock`, plus regression coverage for null objects, `-0` scale normalization, and non-finite `+/-Infinity` bounds (`7/7` tests PASS).
- **`packages/sim/src/fly/{fly,fly.test}.ts`:** Added non-object guards in `flySpeed`, `setFlySpeed`, and `applyWheel`, and guarded `view.pos` finiteness (`ts0`, `s`, `u`, `h`), `fly`, and `input.cur` at entry to `flyStep` before mutating `view.pos` (preventing partial coordinate corruption on `NaN`/`Infinity`), plus regression tests including `ts0 = 1e305` stepping (`10/10` tests PASS).
- **`packages/sim/src/atlas/{atlas,state,snap,atlas.test}.ts`:**
  - Rejected array payloads (`Array.isArray`), nested array elements in `entries`/`waypoints`, and oversized snapshot arrays (`entries > 65_536`, `waypoints > 1_024`, `visitedSectors > 65_536`) before mutating existing atlas state; clamped `#waypointIds.next` to `Number.MAX_SAFE_INTEGER`.
  - Prevented `takePendingSnapshot(NaN)` from poisoning `#lastSyncTick` with `NaN`; hardened `isValidRef`, `isValidPos`, `isFeatureKind`, `withinArrivalHeight`, and `recordDiscovery` validation.
  - Replaced raw `absS(pos)` in `featureRefFor`, `handleLoadAtlas`, and `stepAtlas` with overflow-safe `wrappedAbsS(pos, C)` (reducing `ts0` modulo `C / TILE_BASE_M` before multiplying by `TILE_BASE_M`); normalized `safeOrigin` before stepping along survey rays and guarded array/null feature items in `collectSurveyCandidates`, `stepAtlas`, and `snapFeatureOnRay` (`16/16` tests PASS).
- **`packages/sim/src/digging/{edit-log,raycast,state,system,digging.test}.ts`:**
  - Added `cloneEntry()` in `DigEditLog` so `entries`, `applyEdit().entry`, and `undoLastEdit().entry` never share internal mutable `op.centre` objects or `touched` arrays; added sequence-overflow and invalid `op` checks (`cloneOp`) plus `tick` sanitization.
  - Guarded degenerate `ctx.spec` dimensions in `captureAffectedBefore`, array/non-object/malformed ops in `replayEdits`, array/oversized snapshots (`chunks > 65_536`) in `stageDigSnapshot`, `NaN` hit coordinates in `digRaycastView`, null/array patches in `setDigBrush`, malformed keys in `recordDirtyChunks`, and non-finite `view.pos` / array ops + `centre` cloning in `applyDigOpInternal` (`20/20` tests PASS).
- **`packages/sim/src/presence/{demo-feed,cluster,presence.test}.ts`:**
  - Isolated `createDemoPresenceFeed` snapshots via `cloneHeartbeat()` so caller/subscriber array and object mutations cannot corrupt feed state; added null/`opts`/callback guards, `-0` coordinate normalization, and prototype-key rejection in `publishHeartbeat` (`__proto__`, `constructor`, `prototype`).
  - Hardened `ringPosFromNorm`, `angularOffsetAndChordM`, `batchAngularOffsetsAndChords`, and `clusterPresenceBeacons` against null/array inputs, oversized heartbeat arrays (`> 1_000_000`), `2 * radiusM` overflow (`resolveTwoR`), and extreme opposite `ts0` (`-1e308` vs `+1e308`) via `safeDeltaPosS`; kept WASM exact-position fallback parity when `exactPos` produces non-finite `ds`/`du` (`8/8` tests PASS).

## Verification

- `pnpm biome check packages/sim/src/clock packages/sim/src/fly packages/sim/src/atlas packages/sim/src/digging packages/sim/src/presence`: **`24` files checked, `0` warnings / `0` errors**.
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm turbo run typecheck lint --affected`: **`22/22` tasks PASS** (`1.199 s`).
- `pnpm --filter @arcward/sim exec vitest run --project node`: **`46 passed | 1 skipped (47)` files, `386 passed | 1 skipped (387)` tests** (`8.24 s`; `1` pre-existing skipped test in `src/water/capture.test.ts`). Targeted suites: `clock` `7/7`, `fly` `10/10`, `atlas` `16/16`, `digging` `20/20`, `presence` `8/8` (`61/61` PASS, `0` raw `performance.now()` in `*.test.ts`).
- `pnpm --filter @arcward/web exec vitest run --project node`: **`120/120` files (`561/561` tests) PASS** (`7.05 s`).
- `pnpm --filter @arcward/web build`: **PASS** (`✓ built in 627ms`).
