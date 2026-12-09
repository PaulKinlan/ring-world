# 2026-12-09 — `fix-2611-shared-edits-test-microtask-flake`

- **Agent:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/fix-2611-shared-edits-test-microtask-flake` (from `origin/main` `bba366f5`)
- **Closes:** `#2611`
- **Owns:**
  - `apps/web/src/shared-edits/shared-edits.test.ts`
  - `docs/log/2026-12-09-fix-2611-shared-edits-test-microtask-flake.md`

## Root Cause & Fix

Auditing and running a 10x stress loop on `apps/web/src/shared-edits/shared-edits.test.ts` (`guards in-flight flushQueue() against concurrent undoLastLocalOp() and setRing() races`) revealed two interacting causes for the intermittent `expected +0 to be 1` (`syncedCount`) CI flake:

1. **Uninjected `Date.now()` clock vs `flushQueue()` hoisted `nowMs`:** `createSharedEditsClient` in that test omitted `now`, defaulting to `Date.now()`. `client.ts:434` snapshots `const nowMs = this.#now()` once before the `while` loop, while `submitEdit('op-2')` sets `nextAttemptMs: this.#now()`. Whenever wall-clock `Date.now()` crossed a millisecond boundary between starting `flush1` and submitting `op-2`, `item.nextAttemptMs > nowMs` (`T + 1 > T`) caused `flush1` to skip `op-2` completely and leave `syncedCount === 0`.
2. **Brittle microtask count:** `await Promise.resolve(); await Promise.resolve();` assumed `op-2`'s `POST` would start in at most two microtask turns before `resolvers.shift()?.()` fired.

Fixed both in `apps/web/src/shared-edits/shared-edits.test.ts` (touching zero files outside `owns`):
- Injected deterministic `now: () => 1_000` into `createSharedEditsClient`.
- Replaced `await Promise.resolve()` + `resolvers.shift()?.()` with deterministic condition waiter `nextRequestResolver()` backed by a `waiters` queue in mock `fetchFn` across both Case 1 and Case 2.
- Audited all other tests in `shared-edits.test.ts`: no other wall-clock, timer, or microtask-count assumptions exist.

## Verification

- `biome check apps/web/src/shared-edits/shared-edits.test.ts docs/log/2026-12-09-fix-2611-shared-edits-test-microtask-flake.md` PASS (`0` errors/warnings).
- `pnpm --filter @arcward/web exec tsc --noEmit` PASS.
- `for i in {1..20}; do pnpm --filter @arcward/web exec vitest run src/shared-edits/shared-edits.test.ts || exit 1; done` PASS (`20/20` consecutive runs).
- `node tools/check/src/cli.ts` PASS.
