# Session Log: OPFS `FileSystemSyncAccessHandle` Persistent Worker Binary Tile Cache (`Refs #4797` Slice 2)

- **Date:** 2026-12-10
- **Author:** `[antigravity auto]` (`render-terrain`)
- **Branch:** `antigravity/perf-4797-opfs-tile-cache` (from `origin/main`)
- **Scope:** `Refs #4797` Slice 2 (`docs/design/38-chrome-capabilities.md` §2) — Bounded, feature-detected worker-side OPFS `FileSystemSyncAccessHandle` binary tile cache (`3` files, 100% disjoint from all active PRs, zero main-thread cold-boot cost).

## Design & Changes

- **`apps/web/src/workers/opfs-tile-cache.ts`:**
  - Strictly feature-detected (`navigator.storage.getDirectory` + `FileSystemFileHandle.createSyncAccessHandle`) with zero external or workspace package imports and zero main-thread cold-boot impact.
  - Single bounded fixed-slot binary packfile (`arcward-tile-cache/tiles-s<shard>.bin`, default `64 KiB/slot`, `32 MiB` cap = `512` tiles, per-worker `shardId` `0..15` avoiding `NoModificationAllowedError` contention across parallel worldgen workers).
  - Deterministic canonical key formatting (`formatTileCacheKey`: `${generatorId}|${ringHash}|v${version}|L${lod}|${tx}|${tz}`, strict safe-token/integer validation, `-0 -> 0` normalization, stored verbatim in each slot header to prevent hash collisions).
  - 100% synchronous hot-path `get()` / `put()` / `has()` / `delete()` over one open `FileSystemSyncAccessHandle` using a single pre-allocated scratch buffer, IEEE CRC32 integrity verification over key + payload, persistent monotonic LRU eviction across restarts, and automatic file-level + entry-level version-mismatch eviction.
  - Never throws: degrades cleanly to a no-op handle (`available: false`, `backend: 'none'`) when OPFS/`createSyncAccessHandle` is unavailable (main thread, Node, Safari/Firefox private browsing, `SecurityError`, `QuotaExceededError`, or exclusive lock contention).
- **`apps/web/src/workers/opfs-tile-cache.test.ts`:**
  - 6 tests covering canonical key validation, binary persistence & copy isolation across worker restarts, persistent LRU recency eviction, file-level & entry-level version-mismatch eviction, CRC32 corruption detection/eviction, graceful fallback across all error/unavailable modes (`omitSyncAccess`, `SecurityError`, `NoModificationAllowedError`, `QuotaExceededError`, Node), and a source-level zero-cold-boot main-thread import guard over `main.ts`, `app.ts`, `skeleton/*.ts`, and `flags/*.ts`.

## Verification

- `pnpm --filter @arcward/web exec vitest run --project node --repeats 10 src/workers/opfs-tile-cache.test.ts`: **`6/6` × 10 PASS** (`262 ms`, `0` flakes).
- Uncached off-GPU `pnpm install --frozen-lockfile --prefer-offline && pnpm check --browser=none` (`0` cached, `16 s` on `154a9f8e8`):
  - `19/19` repo checks PASS.
  - `@arcward/web`: `lint` (`1,005` files), `typecheck`, `build` (`0 B` added to bare `/` cold boot), `test:node` **`280/280` files / `1,579/1,579` tests** PASS.
- `[chromium-slot]` full `pnpm check`: queued for final browser verification.
