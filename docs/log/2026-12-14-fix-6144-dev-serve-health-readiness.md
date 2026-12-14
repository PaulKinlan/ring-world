# Fix #6144 — Dev Collector `/_/health` Readiness & Bounded Startup Retries

## Root causes

1. After `#5695` switched `collectorProxy` to lazy-booting `workerd` (`startLocalCollectorWorker`) only on the first collector request, `beforeAll` in `apps/web/dev/serve.test.ts` finished `created.listen()` in `< 0.5 s` without booting `workerd`, deferring the entire cold `wrangler`/`workerd` bundle + startup (`SERVE_SETUP_BUDGET_MS = 18_000 ms`, `180 s` under heavy VM swap) into the `60 s` `'runs the collector routes'` route test (`GET /_/health`).
2. `fetchLoopback` in `apps/web/dev/serve.test.ts` used a `15_000 ms` per-attempt timeout across `4` attempts (`4 * 15 s + backoff = 60,300 ms > 60,000 ms`), aborting legitimate >15 s cold `workerd` boots and overshooting `ROUTE_TEST_TIMEOUT_MS` into an opaque Vitest `TestTimeoutError` instead of bounded diagnostics.
3. `apps/web/dev/serve.ts` relied solely on `startLocalCollectorWorker`'s `worker.ready` handle without confirming HTTP `/_/health` readiness or disposing cleanly if `/_/health` failed early.

## Changes

- `apps/web/dev/serve-readiness.ts`:
  - Extracted `isTransientLoopbackError` and `fetchLoopback`, lowering `DEFAULT_ROUTE_ATTEMPT_TIMEOUT_MS` to `10_000 ms` and clamping each attempt + retry backoff against optional `totalTimeoutMs` so retries never overshoot caller/test deadlines.
  - Added `waitForCollectorReady(healthUrl, opts)` with `45_000 ms` default attempt timeout and `165_000 ms` setup budget (`502`/`503`/`504` + transient socket error retries, `res.body?.cancel()` hygiene, strict JSON `{ ok: true }` verification, immediate fail-fast on non-retryable HTTP errors, unhealthy payloads, or `earlyExitReason`). Transport retry handling wraps only `fetchLoopback` and response body read (`res.text()` / `cancel()`), keeping HTTP status and JSON `{ ok: true }` validation outside so unhealthy payloads mentioning socket tokens reject after 1 attempt without retrying.
- `apps/web/dev/serve.test.ts`:
  - Imported `fetchLoopback` / `waitForCollectorReady`, warmed `/_/health` inside `beforeAll` (`SERVE_SETUP_TIMEOUT_MS = 180_000 ms`), bounded route fetches via `totalTimeoutMs: ROUTE_FETCH_TOTAL_TIMEOUT_MS` (`55_000 ms < 60_000 ms`), kept all 8 real Vite + `workerd` assertions unchanged, and added unit tests covering slow `503`/socket readiness retries, budget clamping, early exit, unhealthy/non-retryable fail-fast (including rejecting `{"ok":false,"reason":"ECONNRESET"}` in 1 call while still retrying genuine `ECONNRESET` socket errors), and bounded deadline diagnostics.
- `apps/web/dev/serve.ts`:
  - Verified `/_/health` readiness via `waitForCollectorReady` right after `startLocalCollectorWorker` and disposed `collector` cleanly if readiness fails.

## Verification

- `pnpm --filter @arcward/web exec vitest run --project node dev/serve.test.ts`: `12/12` passed in `1.45 s` (`[serve.test] Vite (28 ms) + workerd (875 ms, attempts=1) ready in 903 ms`).
- Stage 1 off-GPU checks (`pnpm check --strict --browser=none`) run on pushed head.
