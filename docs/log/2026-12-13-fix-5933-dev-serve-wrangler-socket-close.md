# 2026-12-13 — `fix(web/dev)`: Eliminate 3 unhandled Wrangler `undici` socket-end assertions in `dev/serve.test.ts` (`#5933`, `#5931`)

- **Issues:** `#5933` (duplicate `#5931`)
- **Agent / Model:** `[antigravity gemini-4-hydrogen]` (`render-taa`)
- **Branch:** `antigravity/fix-5933-dev-serve-wrangler-socket-close`

## Root Cause

1. **`wrangler` (`4.164.0`) background metrics dispatcher (`sparrow.cloudflare.com`)**: `apps/web/dev/collector-proxy.ts` started `unstable_startWorker(...)` without `WRANGLER_SEND_METRICS='false'` (unlike `apps/collector/src/test/worker.ts`). Inside sandboxed/proxied test containers, Wrangler's internal `undici.fetch` to `https://sparrow.cloudflare.com/api/v1/event` ignores `res.body`; when the egress proxy closes the connection (`Connection: close`), Wrangler's bundled `Parser3.finish()` asserts `assert(!this.paused)` inside `Socket.onHttpSocketEnd` (`3` unhandled errors mid-suite).
2. **Cleanup race & unconsumed streams**: `collector-proxy.ts` nulled `lazyHandle` before `worker.dispose()` completed across `httpServer.once('close')` + `closeBundle()`, `proxyHttpRequest` did not destroy `upstreamReq` on premature client close, and `apps/web/dev/serve.test.ts` left `7` fetched response streams unconsumed (`mr.body`, `refererRes.body`, `headRes.body`).

## Fix

- **`apps/web/dev/collector-proxy.ts`**:
  - Sets `WRANGLER_SEND_METRICS='false'` when running under `VITEST` / `CI` (unless explicitly configured) before dynamically importing `wrangler`.
  - Deduplicates `cleanup()` via `cleanupPromise` so `closeBundle()` always awaits full `worker.dispose()`, and destroys `upstreamReq` cleanly when `res` closes before `writableFinished`.
- **`apps/web/dev/serve.test.ts` & `apps/web/dev/collector-proxy.test.ts`**:
  - Ensures `WRANGLER_SEND_METRICS ??= 'false'` and explicitly consumes/cancels every `Response.body` (`mr`, `refererRes`, `headRes`, `abortRes`).

## Checks

- `biome check` + `tsc --noEmit` + `dev/serve.test.ts` + `dev/collector-proxy.test.ts` + strict off-GPU `env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` run cleanly on the latest commit.
