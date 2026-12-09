# 2026-12-09 — Harden `web/journal` store flush/dispose race, hydration replay & boot guards (#1939)

- **Agent:** `antigravity gemini-4-neon` (`@water-border`)
- **Issue:** `#1939`
- **Branch:** `antigravity/fix-1939-web-journal-guards`

## What changed

1. **`apps/web/src/journal/store.ts`**
   - Serialized concurrent `flush()` calls via `inFlightFlush` + `drainPending()` `while (pending.size > 0)` loop so `stop()`'s `s.flush().finally(() => s.dispose())` awaits active OPFS/IDB writes and re-drains newly queued writes instead of returning early and closing `idb` mid-transaction.
   - Wrapped each pending `getter()`/`JSON.stringify()` in `try/catch` so a throwing getter cannot abort remaining rings or reject `flush()`.
   - Sanitized `opts.debounceMs` (`Number.isFinite(d) && d >= 0 ? d : DEFAULT_DEBOUNCE_MS`), aborted leaked OPFS `writable` (`await writable.abort?.()`) when `writable.write()`/`close()` fails, and stopped `writeRaw()` from eagerly writing `mem.set(fileKey, text)` ahead of OPFS/IDB (only falling back to `mem` if OPFS/IDB are absent or fail — preventing an in-flight `idbGet` that saw an empty store from falling through to a concurrent `flush()`'s `mem` entry and double-replaying pre-load travel distance).
2. **`apps/web/src/journal/boot.ts`**
   - Tracked `earlyTravelDistanceM` while `hydrating === true` and replayed `earlyEntries` + `earlyTravelDistanceM` onto `log` *only when* `log.importSnapshot(snap)` succeeded (`imported === true`) — preserving pre-load odometer distance when a persisted snapshot loads AND fixing duplicate non-province entries when `snap === null` or rejected.
   - Wrapped `activeStore.load(key)` in `try/catch` so a rejecting custom store never leaves `hydrating === true` permanently.
   - Added `isFinitePos()` / `isFiniteLook()` and finite positive `circumferenceM` guards across `currentPose()`, `horizontalDist()`, `offView`, and `offDiscovery`; fixed survey dedup on backward sim-time rewind (`dt >= 0 && dt < SURVEY_DEDUP_TIME_S`); guarded missing `next?.spec` in `onRingChange()`; added `doc?.activeElement` check to `shouldIgnoreJournalHotkey()`; isolated teardown disposers via `safeCall()` inside `stop()`.
3. **Tests (`apps/web/src/journal/{store.test.ts,boot.test.ts}`)**
   - Added deterministic regression tests covering concurrent `flush()` serialization, throwing getter isolation, OPFS `writable.abort()`, `NaN` `debounceMs`, `earlyTravelDistanceM` replay on import, non-duplication on null/rejected load, non-finite poses, sim-time rewind, missing `next.spec`, `doc.activeElement` hotkey guard, and throwing `stop()` disposer isolation.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/web typecheck`: PASS (`tsc --noEmit` browser + node).
- `pnpm --filter @arcward/web exec biome check src/journal`: PASS (`4` files, `0` errors, `0` warnings).
- `pnpm --filter @arcward/web build`: PASS (`vite build`).
- `pnpm --filter @arcward/web exec vitest run --project node src/journal/store.test.ts src/journal/boot.test.ts src/flags/field-journal.test.ts`: **3/3 files, 7/7 tests PASS**.
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/field-journal.browser.test.ts`: **1/1 file, 1/1 test PASS**.
