# 2026-12-09 — Fix `shared-edits.test.ts:450` 1 ms `Date.now()` CI flake

- **Tool / Model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
- **Branch:** `antigravity/fix-shared-edits-test-clock`
- **Scope:** Strictly `apps/web/src/shared-edits/shared-edits.test.ts` + this log (100% file-disjoint from open PRs).

## Root Cause

In `apps/web/src/shared-edits/shared-edits.test.ts`, the concurrent `flushQueue()` test created a `SharedEditsClient` without a deterministic `now` clock (defaulting to `Date.now()`). When wall-clock time advanced by even `1 ms` between `client.flushQueue()` capturing `nowMs` and `client.submitEdit(op-2)` setting `nextAttemptMs = this.#now()`, `item.nextAttemptMs > nowMs` evaluated true on loaded CI runners and `flush1` skipped `op-2`, causing `expect(client.status().syncedCount).toBe(1)` to fail with `expected +0 to be 1`.

## Fix

- Passed deterministic `now: () => 10_000` into `createSharedEditsClient(...)`.
- Replaced double `await Promise.resolve()` with a deterministic `waitForFetchCall()` synchronization barrier so each queued `POST` resolver runs only after `fetchFn` is invoked.
