# 2026-12-09 — Defensive Hardening of `packages/sim/src/{artifacts,cairns,echo-stones,journal}`

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/fix-sim-artifacts-cairns-echo-journal-guards` (from `origin/main@9d8b6085`)
- **Refs:** `#171`, `#193`, `#194`, `#1109`, `#1641`, `#1691`, `#1719`

## Bugs Found & Fixed

### `packages/sim/src/journal/`
- `log.ts`:
  - **Shared mutable state isolation:** `get()`, `list()`, `queryEntries()`, `recordEntry()`, `togglePinned()`, and `setEntryTags()` previously returned internal `#entries` arrays / mutable entry references (`pos`, `tags`). Extracted `cloneEntry()` so external callers cannot mutate internal `FieldJournalLog` arrays, coordinates, or tag lists.
  - **Degenerate `spec.circumferenceM` & overflow-safe `clonePos`:** `queryEntries` now ignores invalid non-finite/`<= 0` `spec.circumferenceM` (falling back to `#circumferenceM`); `clonePos` verifies `normalisePos()` stays finite.
  - **Snapshot & sequence hardening:** rejected `Array.isArray(raw)` / `Array.isArray(item)`, added `isValidEntryId` blocking `'__proto__'`, `'constructor'`, `'prototype'`, bounded `e.tags.length <= 64`, enforced `seq < Number.MAX_SAFE_INTEGER - 1` so `maxSeenSeq + 1` never reaches `MAX_SAFE_INTEGER`, and guarded `#nextSeq >= Number.MAX_SAFE_INTEGER` in `recordEntry()`.
- `state.ts`: `getWorldFieldJournal()` now checks finite positive `world.ring.circumferenceM` cleanly (matching `stepFieldJournal`) so degenerate rings never create a `FieldJournalLog` with `circumferenceM <= 0`.

### `packages/sim/src/cairns/`
- `log.ts`: added `MAX_CAIRN_COORD = 1e15` bounds to `isFinitePos` and finite verification in `normCairnPos`; rejected prototype IDs (`__proto__`/`constructor`/`prototype`) in `isValidId`; added `#allocSeq` overflow guard (`RangeError` at `MAX_SAFE_INTEGER`); hardened `importSnapshot` against arrays (`Array.isArray(raw)` / `Array.isArray(c)`), upfront `snap.cairns.length` cap, `snap.ops.length <= CAIRN_MAX_OP_HISTORY * 8` (`2048`) DoS bound, and `seq < Number.MAX_SAFE_INTEGER - 1`; enforced per-kind ring caps (`MAX_TRAIL_CAIRNS_PER_RING` / `MAX_BEACONS_PER_RING`) during `replayCairnOps`.

### `packages/sim/src/echo-stones/`
- `log.ts`: blocked prototype keys (`__proto__`/`constructor`/`prototype`) in `isValidId`; hardened `importSnapshot` against `Array.isArray(raw)`, non-plain stone entries (`Array.isArray(s)`), `seq >= Number.MAX_SAFE_INTEGER - 1`, and unbounded `snap.ops.length > ECHO_STONE_MAX_OP_HISTORY * 8` (`4096`) DoS payloads.

### `packages/sim/src/artifacts/`
- `advect.ts`: sanitized non-finite / negative `bottle.traveledM` upfront in `stepRiverBottle` so beaching immediately in dry/shallow water cannot propagate `NaN` into `artifacts.bottle.settle`.
- `state.ts`: `stepArtifacts` guards invalid non-finite or `<= 0` `ring.circumferenceM` / `ring.widthM` cleanly before calling `activeWater(world)`.
- `log.ts`: extracted `isValidId` (rejecting empty, `> 64`, `'__proto__'`, `'constructor'`, `'prototype'`) and `isValidSeq` (`< Number.MAX_SAFE_INTEGER - 1`) shared across `applyPlaceBottle`, `applyPlaceChime`, `importSnapshot`, and `RingArtifactLog.replay`; guarded `#allocSeq` against `MAX_SAFE_INTEGER` exhaustion; rejected `Array.isArray` and `snap.ops.length > ARTIFACT_MAX_OP_HISTORY * 8` (`2048`) DoS arrays in `importSnapshot`.

## Tests & Checks (Post-Final Edit)

- Added targeted regression tests in `artifacts.test.ts` (`11/11`), `cairns.test.ts` (`6/6`), `echo-stones.test.ts` (`9/9`), and `journal.test.ts` (`6/6`).
- `pnpm exec biome check` on all 11 modified sim files (`13ms`) — PASS.
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm turbo run typecheck lint --affected` — PASS (`18/18` tasks, `1.988s`; `@arcward/sim:lint` `203` files).
- `pnpm --filter @arcward/sim exec vitest run --project node` — **`46 passed | 1 skipped (47)`** files, **`381 passed | 1 skipped (382)`** tests (`8.20s`; pre-existing `.skip` in `src/water/capture.test.ts`).
- `pnpm --filter @arcward/web exec vitest run --project node` — PASS (`120/120` files, `554/554` tests, `8.41s`).
- `pnpm --filter @arcward/web build` — PASS (`1.28s`).
