# 2026-12-12 — Fix #5352: Derive Shared-World Optimistic Rollback Cap from Client `maxPendingOps`

- **Issue:** #5352 (`web/shared-world: the 256-entry optimistic cap can untrack a still-pending placement, so its later rejection skips rollback (store-bridge.ts)`)
- **Author:** Antigravity (Gemini)
- **Branch:** `antigravity/fix-5352-optimistic-cap`

## Root Cause

`apps/web/src/shared-world/store-bridge.ts` hardcoded `MAX_TRACKED_OPTIMISTIC_OPS = 256` to cap its `optimistic` rollback map, while `SharedWorldSyncClient` (`apps/web/src/shared-world/client.ts`) allows configuring `maxPendingOps` up to `1024`. Whenever a client ran with `maxPendingOps > 256` and queued more than 256 placements before flushing, `enqueue()` trimmed the oldest entry out of `optimistic` even though the op was still pending in the client queue. A later permanent rejection, retry exhaustion, or overflow eviction hit `!tracked` in `onOpRejected` and skipped rollback, leaving a ghost entity in the local log.

## Changes

- `apps/web/src/shared-world/client.ts`:
  - Extracted `MAX_PENDING_OPS_LIMIT = 1024` for the `maxPendingOps` clamp.
  - Added read-only `maxPendingOps(): number` on `SharedWorldSyncClient` so consumers can query the effective queue cap without duplicating constants.
- `apps/web/src/shared-world/store-bridge.ts`:
  - Derived `maxTrackedOptimisticOps` from `Math.max(256, client.maxPendingOps())` (with a `1024` fallback for duck-typed clients without `maxPendingOps()`), keeping `import type` from `./client.ts` so lazy bundle boundaries stay untouched.
  - Guarded `enqueue()` with `try/finally` and an `enqueueDepth` counter so an exception or re-entrant `onRollback` push never leaks or prematurely trims still-pending entries, and only consults `client.status().pendingCount` on the slow path (`optimistic.size > maxTrackedOptimisticOps`), bounded at `2 * maxTrackedOptimisticOps`.
- `apps/web/src/shared-world/shared-world.test.ts`:
  - Added a deterministic unit regression test covering `maxPendingOps: 300` (300 pending placements, overflow eviction rollback of `cairn-0`, permanent HTTP 400 rollback of `cairn-1`, and ack of the remaining 299) and the `1024` upper clamp ceiling (`maxPendingOps: 2048` clamped to `1024`, overflow rollback of `max-0`).

## Verification

- `pnpm exec biome check apps/web/src/shared-world/client.ts apps/web/src/shared-world/store-bridge.ts apps/web/src/shared-world/shared-world.test.ts` — passed (0 errors).
- `pnpm --filter @arcward/web exec vitest run src/shared-world/shared-world.test.ts` — 16/16 tests passed in 50 ms.
- `CI=true pnpm install --frozen-lockfile && CI=true pnpm check` on latest commit with `origin/main` merged in.
