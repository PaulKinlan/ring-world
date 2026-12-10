# Log: M4 Shared Worlds `/w/` Sync Polish — Multi-Region Handoff, Retry Telemetry & Optimistic Rollback

- **Date:** 2026-12-10
- **Author:** `[antigravity gemini-4-neon]` (`contracts`)
- **Branch:** `antigravity/feat-m4-shared-world-sync-v2`
- **Scope:** Strictly `apps/web/src/shared-world/**` + this log file (disjoint from `live-presence/` and `shared-edits/`; zero new HUD elements; cold-boot-diet safe; zero edits to `packages/core` or `pnpm-lock.yaml`).

## What changed

1. **`apps/web/src/shared-world/types.ts`**:
   - Added `SharedWorldRejectionKind` (`'permanent' | 'exhausted' | 'evicted'`), `SharedWorldRegionHandoffEvent`, and `SharedWorldSyncTelemetry`.
   - Extended `SharedWorldSyncStatus` additively with `activeRegions`, `handoffCount`, `retryCount`, `rejectedCount`, and `evictedCount`.
2. **`apps/web/src/shared-world/client.ts`**:
   - **Multi-Region Handoff Hardening:** `setPosition()` detects primary region crossings and newly entered border-adjacent regions (`256 m` pre-fetch margin, including `s = 0 / C` wrap seams), increments `handoffCount`, emits `obs.count('shared_world.region_handoff', 1)` + `onRegionHandoff`, and triggers eager non-reentrant sync (or queues `#pendingHandoffResync` if a pull is already in flight, draining immediately in `syncNow()`).
   - **Bounded LRU Cursor Pruning:** Caps tracked region cursors at `maxTrackedCursors` (default `64`) while never evicting active regions so long ring circumnavigations stay memory-bounded.
   - **Retry & Eviction Telemetry + `Retry-After`:** Parses HTTP `Retry-After` headers (seconds or HTTP-date, clamped to `MAX_BACKOFF_MS`) on `429`/`503`, emits `obs.count` telemetry for `op_retry`, `op_exhausted`, `op_evicted`, `op_rejected`, `op_sent`, and notifies `onOpAck` / `onOpRejected` listeners (including queue overflow evictions).
3. **`apps/web/src/shared-world/store-bridge.ts`**:
   - Added automatic **optimistic op rollback** for rejected, retry-exhausted, or evicted local `place`/`stamp` ops across `RingCairnLog`, `RingEchoStoneLog`, and `RingMarkingLog`, persisting rolled-back snapshots to stores, emitting `obs.count('shared_world.op_rollback', 1)`, and invoking optional `onRollback`.
4. **`apps/web/src/shared-world/boot.ts` & `shared-world.test.ts`**:
   - Exposed `telemetry()` on `SharedWorldSyncController`.
   - Added deterministic unit tests covering eager multi-region handoff across `s = 0 / C`, in-flight handoff resync, LRU cursor pruning, `Retry-After` backoff, retry exhaustion, queue eviction, and optimistic rollback across all 3 sim logs/stores.

## Verification

- `node tools/check/src/cli.ts`: **PASS (17/17 repo checks, including `pr-quality-guards`)**
- `pnpm exec biome check apps/web/src/shared-world/`: **PASS (5 files, 0 issues)**
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **PASS (0 errors)**
- `pnpm --filter @arcward/web exec vitest run --project node src/shared-world/shared-world.test.ts src/skeleton/flags.test.ts src/skeleton/bundle-diet.test.ts`: **PASS (3/3 files, 18/18 tests, `881 ms`)**
- `pnpm --filter @arcward/web exec vite build`: **PASS (1,880 modules, `980 ms`)**
