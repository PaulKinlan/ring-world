# Session Log — 2026-12-09 — Fix #2018: `@arcward/web` `echo-stones/store` Guards

- **Agent / Model:** `m2-craft` (`antigravity gemini-4-neon`)
- **Issue:** `#2018`
- **Branch:** `antigravity/fix-2018-web-echo-stones-store-guards`
- **Scope:** Strictly `apps/web/src/echo-stones/{store.ts,store.test.ts}` + this session log (100% disjoint from PR #1888's `boot.{ts,test.ts}`).

## Summary of Changes
1. **`apps/web/src/echo-stones/store.ts`**:
   - Serialized concurrent `flush()` calls via `inFlightFlush` + `while (pending.size > 0)` drain loop (`flushOnce`) so `stop()`'s `flush().finally(() => dispose())` awaits active OPFS/IDB writes instead of closing `openDb` mid-transaction.
   - Tracked committing snapshots in `inFlightSnapshots` and checked `latestBuffered(ringKey)` (`pending.get(rk) ?? inFlightSnapshots.get(rk)`) across all `load()` checkpoints so rapid ring switching mid-flush never reads stale storage.
   - Aborted failed OPFS `writable` streams (`await writable.abort?.()`) on write failure instead of calling `writable.close()` and committing partial writes.
   - Guarded `load()` against non-string `ringKey` and non-finite/non-positive `circumferenceM`, guarded `save()` against nullish `snapshot`, isolated throwing `opts.onRejected` in `reportRejected()`, and isolated `db.close()` / `removeEventListener()` throws via `safeCloseDb()`.
2. **`apps/web/src/echo-stones/store.test.ts`**:
   - Added regression tests covering concurrent `flush()` serialization, mid-flush `load()` returning committing snapshots, OPFS `abort()` on write failure, invalid `load()`/`save()` inputs, and throwing `onRejected` isolation.

## Verification & Measurements
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web run typecheck`: PASS (browser + node)
- `biome check apps/web/src/echo-stones/store.ts apps/web/src/echo-stones/store.test.ts`: PASS (`0` issues)
- `pnpm --filter @arcward/web run build`: PASS (`vite build`)
- `pnpm --filter @arcward/web exec vitest run --project node src/echo-stones/store.test.ts`: **1/1 file, 6/6 tests PASS**.
