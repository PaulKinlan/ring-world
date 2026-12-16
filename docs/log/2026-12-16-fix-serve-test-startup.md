# Dev server startup phase bounds and diagnostics (#6942)

## Root cause

Under high VM load and swap contention during `pnpm check`, `apps/web/dev/serve.test.ts` `beforeAll` could fail with an opaque Vitest `HookTimeoutError: Hook timed out in 180000ms` instead of retrying or surfacing which setup phase stalled:

1. `apps/web/dev/collector-proxy.ts` (`startLocalCollectorWorker`) ran `import('wrangler')`, `unstable_startWorker`, `worker.ready`, and `worker.url` without any per-attempt timeout (`bootTimeoutMs`), cleanup timeout (`disposeTimeoutMs`), or `NO_UPDATE_NOTIFIER=1` suppression. A single stalled `unstable_startWorker` or `worker.ready` call kept `lazyBoot` wedged for the entire 180 s hook.
2. `collectorProxy` `cleanup()` awaited `boot.catch(() => null)` without a timeout bound, so `created.close()` in `serve.test.ts` `beforeAll`'s `catch` handler blocked past the `10_000 ms` hook safety margin whenever `lazyBoot` was stalled.
3. `apps/web/dev/serve.test.ts` clamped `remainingHookMs` up to `Math.max(10_000, ...)` (allowing slow Vite setup + `waitForCollectorReady` to exceed `180_000 ms`), aborted loopback `/_/health` probes at `45 s` while Wrangler cold-boot was still finishing, and reported phase timings only on success.
4. `apps/web/vite.config.ts` (`buildCommitSha`) spawned a synchronous `git rev-parse HEAD` subprocess even when `command === 'serve'` under Vitest.

## What changed

- `apps/web/vite.config.ts`: skipped synchronous `git rev-parse HEAD` in `buildCommitSha(command)` when `command === 'serve'` under Vitest (`buildId('serve')` already skips git).
- `apps/web/dev/collector-proxy.ts` & `apps/web/dev/collector-proxy-worker.ts`:
  - Extracted Wrangler boot lifecycle into `collector-proxy-worker.ts` (keeping both modules well under 600 LOC), adding per-phase timing instrumentation (`CollectorBootPhaseStats`, `getLastCollectorBootStats`, `formatCollectorBootStats`), `NO_UPDATE_NOTIFIER=1` under `VITEST`/`CI`, and bounded `bootTimeoutMs` (default `60_000 ms` under `VITEST`) + `disposeTimeoutMs` (`5_000 ms`) across `import('wrangler')`, `unstable_startWorker`, `worker.ready`, `worker.url`, and `cleanup()`.
  - Made timed-out late worker handles/temp directories dispose asynchronously without blocking `server.close()`.
  - Propagated boot error context to `503` responses so `waitForCollectorReady` retries cleanly after a stalled attempt resets `lazyBoot`.
- `apps/web/dev/collector-proxy-http.ts` and `apps/web/dev/serve-readiness.ts`: attached sanitized `X-Arcward-Collector-Error` diagnostic header on `503` boot failures (keeping JSON `{ error: 'collector unavailable' }` unchanged) and surfaced it in `waitForCollectorReady` timeout diagnostics.
- `apps/web/dev/serve.test.ts`: overlapped `import('wrangler')` warmup with Vite config/server creation, fixed `remainingHookMs` budget enforcement, aligned `COLLECTOR_READY_ATTEMPT_TIMEOUT_MS` (`65_000 ms`) with the `60_000 ms` boot bound, bounded failure `created.close()` (`5_000 ms`), and recorded per-phase timings on both success and failure.
- Added unit tests in `apps/web/dev/collector-proxy.test.ts` (stalled `startWorkerFn` timeout + 503 diagnostics + retry recovery + non-blocking `vite.close()` + late handle disposal) and `apps/web/dev/serve.test.ts` (`X-Arcward-Collector-Error` diagnostic propagation).

## Verification and measurements

- Baseline (unloaded, before changes):
  - `env -u CI pnpm --filter @arcward/web exec vitest run dev/serve.test.ts`: `Vite (24 ms) + workerd (831 ms, attempts=1) ready in 855 ms` (`14 tests`, `1120 ms`).
  - Full `@arcward/web test:node`: `Vite (43 ms) + workerd (922 ms, attempts=1) ready in 965 ms` (`1202 ms`).
- Post-fix (`5` consecutive runs of `env -u CI pnpm --filter @arcward/web exec vitest run dev/serve.test.ts dev/collector-proxy.test.ts`):
  - Run 1: `Vite (17 ms: config=1 ms, createServer=10 ms, listen=6 ms) + workerd (867 ms, wranglerImport=377ms, startWorker=66ms, workerReady=169ms, total=613ms) ready in 884 ms` (`1159 ms`, `25/25` passed).
  - Run 2: `Vite (17 ms: config=2 ms, createServer=8 ms, listen=7 ms) + workerd (779 ms, total=457ms) ready in 796 ms` (`1054 ms`, `25/25` passed).
  - Run 3: `Vite (16 ms: config=1 ms, createServer=9 ms, listen=6 ms) + workerd (776 ms, total=461ms) ready in 792 ms` (`1078 ms`, `25/25` passed).
  - Run 4: `Vite (15 ms: config=1 ms, createServer=9 ms, listen=5 ms) + workerd (766 ms, total=449ms) ready in 781 ms` (`1053 ms`, `25/25` passed).
  - Run 5: `Vite (17 ms: config=2 ms, createServer=9 ms, listen=6 ms) + workerd (788 ms, total=465ms) ready in 805 ms` (`1072 ms`, `25/25` passed).
- Stage-1 check (`0` Chromium): recorded on the pull request after merging `origin/main`.
