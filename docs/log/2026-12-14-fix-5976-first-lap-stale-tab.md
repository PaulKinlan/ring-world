# 2026-12-14 — Prevent stale First Lap tabs from overwriting newer shared storage (`#5976`)

- **Issue:** `#5976`
- **Branch:** `antigravity/fix-5976-first-lap-stale-tab`
- **Owner / tool:** `[antigravity gemini-flash-next]`

## What changed

1. **`apps/web/src/first-lap/model.ts`:**
   - Added monotonic `revision` tracking (`revision` persisted alongside `LapSnapshot` with backward-compatible `revision = 0` fallback for legacy un-revisioned snapshots) plus `dirty` change tracking on `createFirstLapModel()`.
   - Guarded `flush()` and `setRing()` so unchanged (`!dirty` or identical serialized snapshot) models never call `storage.setItem()`.
   - Guarded `save()` against stale revisions by reading and validating current storage via a scratch `LapTracker` (`probe.importSnapshot(...)`) before writing: whenever storage holds a newer revision (or an external un-revisioned snapshot change), `save()` refuses to overwrite it and reconciles the stale model forward via `applyStoredSnapshot()` + `publish()`. Preserved `dirty = true` if `storage.setItem()` throws.
   - Added `sync()` on `FirstLapModel` and called it inside `start()` and `abandon()` before mutating tracker state so stale tabs preserve prior completed laps, avoid double-starting over active laps, and avoid resurrecting abandoned laps.
2. **`apps/web/src/first-lap/boot.ts`:**
   - Updated `visibilitychange` handling so switching back to `visibilityState === 'visible'` syncs newer storage progress (and updates `syncLapCairn()` via `runWithCairnSync()`) while hiding/`pagehide` only flushes dirty non-stale snapshots cleanly; added optional `win` option in `AttachFirstLapOptions` for clean `pagehide` testing.
3. **`apps/web/src/first-lap/first-lap.test.ts`:**
   - Added unit tests reproducing `#5976` (`start in A, flush idle B -> A reload retains progress`) and covering unchanged flush suppression, stale `onView`/`flush` collision, post-abandon stale tab protection, `start()` lap-history preservation, and attached-controller `visibilitychange` (`hidden`/`visible`), `pagehide`, abandonment, and resume with shared storage.

## Verification

- Verified `pnpm --filter @arcward/web exec vitest run --project node src/first-lap/first-lap.test.ts`, `pnpm exec biome check --write`, and off-GPU `env -u CI pnpm check --strict --browser=none` (`0` Chromium procs).
