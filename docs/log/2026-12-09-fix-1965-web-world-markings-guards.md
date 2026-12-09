# 2026-12-09 — Fix #1965: web/world-markings store flush serialization, pre-load merge, and render-bridge/boot guards

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Issue:** #1965
- **Scope:** `apps/web/src/world-markings/{store.ts,boot.ts,render-bridge.ts,store.test.ts,render-bridge.test.ts}`

## Changes
1. **`apps/web/src/world-markings/store.ts`:**
   - Serialized concurrent `flush()` calls via `inFlightFlush` + `while (pending.size > 0)` drain loop (`flushOnce`) so `stop()`'s `flush().finally(() => dispose())` awaits active OPFS/IDB writes instead of closing `openDb` mid-transaction.
   - Tracked `inFlightSnapshots` during active `flushOnce()` batches so `load()` checks `pending.get(ringKey) ?? inFlightSnapshots.get(ringKey)` instead of reading stale disk data mid-flush.
   - Guarded `load()` against non-finite/non-positive `circumferenceM`; aborted failed OPFS `writable` streams via `writable.abort?.()` instead of committing partial writes with `close()`; wrapped `opts.onRejected` and `openDb.close()` in `try/catch`.
2. **`apps/web/src/world-markings/boot.ts`:**
   - Cleared departing `prevRingKey` before swapping `activeRingKey` in `loadRing()` so decals from the departing ring are cleared deterministically.
   - Tracked `ringDirty` and merged persisted snapshots with pre-load local placements on async `loadRing()` resolution (re-saving the merged snapshot) instead of clobbering pre-load stamps; wrapped `store.load()` in `try/catch`.
   - Guarded `currentView()`, `offView`, `onRingChange`, `movedEnough()`, and initial hydration against non-finite `pos`/`look`/`live.tick`/`timeS`, `circumferenceM <= 0`, and missing `next.spec`.
   - Distinguished invalid pigment (`'invalid-pigment'`) from invalid stamp (`'invalid-stamp'`) on catalog rejection.
   - Isolated every teardown step in `stop()` in `try/catch` so `store.flush()` / `store.dispose()` always execute.
3. **`apps/web/src/world-markings/render-bridge.ts`:**
   - Early-returned on duplicate `bindPort(port)` (`if (activePort === port) return;`) to avoid attaching duplicate `message` listeners.
   - Guarded `ringKey(spec)` in `onRing()` and `onPasses()` against malformed/nullish `RingSpec` so `baseHooks` still run.
4. **Tests (`store.test.ts`, `render-bridge.test.ts`):**
   - Added regression tests covering concurrent `flush()` serialization, `inFlightSnapshots` mid-flush `load()`, non-finite/non-positive `circumferenceM`, async `loadRing()` pre-load stamp merge, `live.tick: NaN`, departing `ringKey` clear ordering, `'invalid-pigment'` messaging, duplicate `bindPort` idempotence, and malformed `RingSpec` hooks.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: PASS
- `./node_modules/.bin/biome check` on all 5 modified files: PASS (`0` issues)
- `./node_modules/.bin/vitest run --root apps/web --project node src/world-markings/store.test.ts src/world-markings/render-bridge.test.ts src/flags/world-markings.test.ts`: **3/3 files, 12/12 tests PASS** (`722 ms`)
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/flags/world-markings.browser.test.ts`: **1/1 file, 1/1 test PASS**
- `./node_modules/.bin/vite build apps/web`: PASS
