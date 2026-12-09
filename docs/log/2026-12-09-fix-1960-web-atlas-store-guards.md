# 2026-12-09 — Fix #1960: Web Atlas Store Concurrency, Clock & Teardown Guards

- **Agent / Model:** `antigravity gemini-4-neon` (swarm worker `testkit-fix`)
- **Issue:** #1960
- **Branch:** `antigravity/fix-1960-web-atlas-store-guards`

## Summary of Changes

Strictly scoped to `apps/web/src/atlas-store/{store.ts,boot.ts,validate.ts,store.test.ts,store.browser.test.ts}`:

1. **`apps/web/src/atlas-store/store.ts`**
   - Serialized `flush()` via `inFlightFlush` with a draining `runFlushPass()` loop while keeping synchronous readwrite transaction startup on `pagehide` when `openDb !== null` and idle, preventing `attachAtlasStore()` teardown (`flush().finally(() => dispose())`) from closing `IDBDatabase` mid-transaction when a prior flush is already in flight.
   - Tracked drained-but-uncommitted snapshots in `inFlightSnapshots` (checked by `latestBuffered(ringKey)` across all four `load()` checkpoints) so rapid ring switches (`A -> B -> A`) never miss a snapshot currently committing to IndexedDB.
   - Guarded `writeBatchSync()` timestamp generation via `safeNow()` (falling back to `Date.now()` if a custom `now()` throws or returns non-finite), isolated `obs.event` and `opts.onRejected` in `reportRejected()`, guarded non-string `ringKey` and nullish `snapshot`, re-checked `disposed` after `validateAtlasRecord()` in `rings()`, and isolated `removeEventListener()` / `db.close()` in `dispose()`.
2. **`apps/web/src/atlas-store/boot.ts`**
   - Replaced shared mutable `rejected` boolean in `attachAtlasStore()` with per-visit `{ key, rejected }` objects so stale rejection closures cannot leak across ring switches, and consumed `opts.initialSnapshots` entries once per ring so returning to a ring later does not replay boot-time snapshots.
   - Guarded missing `next?.spec` and throwing `ringKey()` in `attachAtlasStore()` / `onRingChange()`.
   - Guarded nullish `snapshot`, throwing `opts.wasRejected?.()`, throwing `link.sendLoadAtlas()`, throwing `store.save()`, and synchronous `store.load()` throws in `bindAtlasChannel()` so worker teardown cannot leak unhandled rejections; isolated `offRing?.()` and `binding.stop()` in teardown.
3. **`apps/web/src/atlas-store/validate.ts`**
   - Guarded non-finite `raw.version` (`NaN`/`Infinity`) before emitting `foundVersion` telemetry and rejected empty/non-string `expectedRingKey` with `ring-key-mismatch`.
   - Rebased `sliceStart` on backward/non-finite clock reads via `safeClock()` + `maybeYield()`, and checked slice budget at transitions between `entries`, `waypoints`, and `visitedSectors`.
4. **Tests**
   - Added Node unit suite `apps/web/src/atlas-store/store.test.ts` (4 tests covering serialized `flush()`/`dispose()` + in-flight `load()` visibility, broken `now()`/`onRejected`/`dispose()` isolation, `validateAtlasRecord()` clock/version guards, and `attachAtlasStore()`/`bindAtlasChannel()` teardown/malformed-input isolation).
   - Added real Chromium IndexedDB concurrent `flush()` + `dispose()` regression test in `apps/web/src/atlas-store/store.browser.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web exec tsc --noEmit`: PASS
- `pnpm exec biome check apps/web/src/atlas-store`: PASS (6 files, 0 issues)
- `pnpm --filter @arcward/web exec vitest run --project node src/atlas-store/store.test.ts`: PASS (1/1 file, 4/4 tests)
- `pnpm --filter @arcward/web exec vitest run --project node src/flags/app-atlas-store.test.ts`: PASS
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/atlas-store/store.browser.test.ts`: PASS (1/1 file, 10/10 tests; 10,000-entry load `best=6.97 ms`, budget `< 50 ms`)
