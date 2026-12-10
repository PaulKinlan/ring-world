# 2026-12-10 — M4 `/w/` Shared World Sync v2: Option B `3L+3W` Habitat Honesty, Pull Backoff & Passive Lifecycle Hygiene

**Tool / Model:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
**Branch:** `antigravity/feat-shared-world-sync-v2`

## What changed

1. **O'Neill Option B `3L+3W` & `>= 24` Generator Metadata Honesty (`apps/web/src/shared-world/{types.ts,client.ts,boot.ts}`):**
   - Added pure `normalizeSharedWorldGenerator`, `resolveSharedWorldOptionBPairCount` (normalizing even `6`, odd `3`, and defaulted `generator: 'oneill-banded-v1'` when `bands` is omitted -> `3` pairs, while returning `0` on Open Rings and Option A continuous cylinders `bands: 1`), and wrap-safe multi-tile `classifySharedWorldStrip` (`open-ring` | `option-a-cylinder` | `land-strip` | `window-strip`).
   - Preserved 100% of `#3341`'s `SharedWorldSyncStatus` contract (`activeRegions: readonly SharedWorldRegionCoord[]`, `rejectedCount`, `evictedCount`, `handoffCount`, `retryCount`, `online`, `lastError`) while adding additive habitat fields (`generator`, `habitatEnds`, `optionBPairCount`, `stripSurface`) on `SharedWorldSyncStatus` & `SharedWorldRegionHandoffEvent`, plus `habitat()` / `stripAt()` on `SharedWorldSyncClient` and `habitat()` on `SharedWorldSyncController`.
   - Wired `app.spec.{generator,ends,bands}` into `createSharedWorldSyncClient` and `onRingChange` -> `client.setRing(..., habitat)`.

2. **Resilient Pull/Reconnect Backoff & Clean Ring-Change Teardown (`apps/web/src/shared-world/{client.ts,boot.ts}`):**
   - Added deterministic capped exponential pull backoff (`baseBackoffMs * 2 ** (failures - 1)`, capped at `MAX_BACKOFF_MS = 60_000 ms`, honoring `Retry-After` on `429`/`5xx` region GET responses) with additive telemetry (`pullRetryCount`, `lastPullBackoffMs`, `nextPullAllowedMs`) and `obs.count('shared_world.pull_backoff', 1)`.
   - Gated automatic background poll ticks & eager region-handoff syncs on `now >= nextPullAllowedMs` to prevent collector hammering during transient outages, while resetting pull backoff immediately on `200` pull success, `online` reconnect, `setRing()`, and `stop()`.
   - Guarded `dispatchStatus` in `boot.ts` with `if (stopped) return;` so no post-`stop()` async settlement can emit `arcward:shared-world-sync`.

3. **Passive `{ passive: true }` Lifecycle Listeners & `WeakSet<Event>` Deduplication (`apps/web/src/shared-world/client.ts`):**
   - Registered `visibilitychange`, `online`, and `offline` with `{ passive: true }` and deduplicated repeated/bubbled Event instances via `WeakSet<Event>`, detaching every listener cleanly in `stop()`.

4. **Tests (`apps/web/src/shared-world/shared-world.test.ts`):**
   - Verified `>= 24` live `@arcward/worldgen` generators via `listWorldGenerators()`, arbitrary future generator slug normalization, Option B `3L+3W` (`bands: 6`, `bands: 3`, defaulted `oneill-banded-v1`, Option A `bands: 1`, open ring), multi-tile `ts0` wrap strip classification, `boot.ts` habitat propagation & post-`stop()` silence, `429 Retry-After` pull backoff + handoff suppression + `online`/`setRing` reset, `{ passive: true }` listener options, `WeakSet<Event>` dedup, and zero listener leaks on `stop()`.

## Checks & Measurements

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm exec biome check apps/web/src/shared-world/`: **5 files, 0 issues**
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.node.json --noEmit`: **0 errors**
- `pnpm --filter @arcward/web exec vitest run --project node src/shared-world/shared-world.test.ts src/skeleton/bundle-diet.test.ts`: **2/2 files, 16/16 tests PASS**
- `pnpm --filter @arcward/web exec vite build`: **PASS**
