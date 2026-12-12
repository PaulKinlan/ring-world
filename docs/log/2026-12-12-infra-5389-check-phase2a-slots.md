# 2026-12-12 — Infra #5389 Slice 2: Cross-Worktree Phase 2a Check Slots & Deferred Browser Pre-Warm

**Issue:** #5389 (Slice 2)  
**Branch:** `antigravity/infra-5389-check-phase2a-slots` (`Refs #5389`)  
**Scope:**
- `tools/check/src/check-slots.ts`
- `tools/check/src/check-slots.test.ts`
- `tools/check/src/run-check.ts`
- `tools/check/src/run-check.test.ts`
- `docs/log/2026-12-12-infra-5389-check-phase2a-slots.md`

## Problem

When multiple worktrees execute `pnpm check` simultaneously, Turbo Phase 2a (`typecheck`, `lint`, `test:node`, `build`) launched unbounded concurrent package DAGs without cross-worktree serialization while pre-warming Playwright Chromium servers before Phase 2a even began. That amplified process-spawn churn and multi-worktree CPU/RAM/swap oversubscription, causing sporadic test-runner and server connection timeouts under parallel load.

## Changes

- **`tools/check/src/check-slots.ts`**:
  - Implemented an atomic `O_EXCL` (`wx`, `0o600`) PID + token + stale-reclaim lockfile semaphore (`acquireCheckSlot`) with `prefix: 'check'`, configurable via `ARCWARD_CHECK_SLOTS` (default `2` locally, `1` on CI, `0`/`off` disables locking) and `ARCWARD_CHECK_SLOT_DIR` (default `join(tmpdir(), 'arcward-check-slots')`).
  - Added token-verified lock release guarded by a short-lived per-slot `.reclaim` mutex, stale dead-PID/expired-lease reclamation, clean `exit` listener detach, and `shouldAbort` wakeups.
  - Added `resolveCheckConcurrency({ slots, cores, env })` honoring `ARCWARD_CHECK_CONCURRENCY` (`>= 1`), defaulting Turbo Phase 2a `--concurrency` to `2` in multi-slot mode (`slots >= 2`) so concurrent worktrees remain bounded within host cores, and falling back to `min(4, max(2, floor(cores / 4)))` in single-slot or unlocked runs.
- **`tools/check/src/run-check.ts`**:
  - Acquired the Phase 2a `'check'` slot strictly around Phase 2a and always released it in a `finally` block before Phase 2b (`test:browser`) begins, preventing Phase 2a check slots and Phase 2b browser slots from nesting or deadlocking.
  - Deferred `startSharedBrowserServer()` pre-warming until after the Phase 2a check slot is acquired so queued worktrees do not hold idle Chromium server processes in memory while waiting.
  - Wired `resolveCheckConcurrency` for Phase 2a `--concurrency` and ensured `SIGINT`/`SIGTERM` release the active check slot and close any shared browser handle cleanly.
- **`tools/check/src/check-slots.test.ts` & `tools/check/src/run-check.test.ts`**:
  - Added unit tests covering slot defaults/overrides, `resolveCheckConcurrency`, `ARCWARD_CHECK_SLOT_DIR`, atomic bounded slot acquisition, blocking until release, dead-PID/expired-lease reclamation, token-verified release safety, `shouldAbort`/timeout handling, and `run-check.ts` Phase 2a ordering & signal cleanup.

## Verification

- Verified `pnpm --filter @arcward/tool-check` lint, typecheck, and Vitest suite plus full uncached `TURBO_FORCE=true pnpm check --strict` (recorded on PR).
