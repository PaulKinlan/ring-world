# Log: `fix-6071-report-visibility-test-isolation` (#6071)

- **Date:** 2026-12-14
- **Author:** `[antigravity gemini-flash-next]` (`@render-sky`)
- **Issue:** [test(web): src/echo-stones/remote.test.ts leaks module state into src/player-reports/hidden.test.ts](https://github.com/PaulKinlan/ring-world/issues/6071) (`Closes #6071`)
- **Branch:** `antigravity/fix-6071-report-visibility-test-isolation`

## Root Cause & Fix

Because `apps/web/vitest.config.ts` runs `@arcward/web:test:node` with `nodeIsolate: false`, test files scheduled sequentially on the same worker share Vitest's module cache:

1. `apps/web/src/echo-stones/remote.test.ts` imported `./report-visibility.ts` and called `hideReported({ kind: 'echo-stone', ringKey: VALID_RING_KEY, targetId: 'es-agent-5' })` without resetting Vitest's module cache or cleaning up `localStorage` afterward, leaving `hidden: Set<string>` populated across files.
2. `apps/web/src/player-reports/hidden.test.ts` called `vi.resetModules()` only in `afterEach`, not `beforeEach`, so when scheduled after `remote.test.ts` in the same Node worker (`--maxWorkers=1 --fileParallelism=false --no-cache`), its first `await import('../echo-stones/report-visibility.ts')` inherited the stale module instance containing `'echo-stone/1:0123456789abcdef:fedcba9876543210/es-agent-5'`.

Fixed both ends cleanly:
- Added `afterAll` cleanup (`localStorage.removeItem('arcward.report-hidden.v1')`, `vi.unstubAllGlobals()`, `vi.resetModules()`) in `apps/web/src/echo-stones/remote.test.ts`.
- Added `beforeEach(() => { vi.unstubAllGlobals(); vi.resetModules(); })` in `apps/web/src/player-reports/hidden.test.ts`.

## Verification

- Reproduced failure pre-fix: `pnpm --filter @arcward/web exec vitest run --project node --maxWorkers=1 --fileParallelism=false --no-cache src/echo-stones/remote.test.ts src/player-reports/hidden.test.ts` failed `hidden.test.ts:21` with `["echo-stone/1:0123456789abcdef:fedcba9876543210/es-agent-5", "build/one/wall"]`.
- Verified both orderings pass post-fix and ran `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` (`0` Chromium launched) on the latest committed HEAD.
