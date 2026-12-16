# Session Log — 2026-12-16 — `web/dev: fix transient 503 loopback/socket flake in collector-proxy`

- **Task:** `#6962` (`bug`, `size-S`, `found`)
- **Branch:** `antigravity/fix-collector-proxy-flake-6962` (`origin/main` @ `1cbdfb30d`)
- **Author:** `[antigravity worker]`
- **Goal:** Eliminate transient `503` responses on valid loopback requests (e.g. `GET /_/health?probe=1`) in `apps/web/dev/collector-proxy` under full `@arcward/web` `test:node` concurrency (`nodeIsolate: false`).

## Root Cause & Fix

- In Node 26, `http.globalAgent` enables `keepAlive: true` by default, and `@arcward/web` runs `test:node` with `nodeIsolate: false`, sharing `http.globalAgent` across ephemeral test servers in a worker process. Additionally, `resolveUpstream().then(...)` suspends across an async boundary before `req.pipe(upstreamReq)` runs on bodyless `GET`/`HEAD` requests.
- Extracted HTTP/WebSocket forwarding from `apps/web/dev/collector-proxy.ts` (`446` LOC) into `apps/web/dev/collector-proxy-http.ts` (`175` LOC), keeping all files well under the `600`-LOC ceiling:
  - Disabled shared `http.globalAgent` keep-alive pooling (`agent: false`) on proxied upstream requests.
  - Replaced `req.pipe(upstreamReq)` with `req.resume(); upstreamReq.end()` when there is no request body or `req.readableEnded` is already true, avoiding stalled/raced bodyless `GET`/`HEAD` requests across async `resolveUpstream()`.
  - Added a bounded single retry (`attempt === 0`) for transient pre-header upstream socket resets (`ECONNRESET`, `ECONNABORTED`, `EPIPE`, `ETIMEDOUT`) on idempotent bodyless `GET`/`HEAD`/`OPTIONS` requests when the downstream client has not closed, while returning `503` immediately for non-idempotent requests (`POST`) and offline / `ECONNREFUSED` upstreams.
- Added deterministic regression tests in `apps/web/dev/collector-proxy.test.ts` covering `ECONNRESET` recovery on `GET`, non-retry `503` on `POST`, and a `24`-request concurrent loopback `/_/health` burst.

## Checks

- Biome (`3/3`), `tsc --noEmit`, `dev/collector-proxy.test.ts` (`9/9`), and `dev/serve.test.ts` (`14/14`): passed (`2/2` files, `23/23` tests).
- Stage-1 (`env -u CI pnpm check --strict --browser=none`, `0` Chromium): `pnpm check passed on 838426151 in 53 s` (`24/24` repo checks in `5.2 s`, `@arcward/web` typecheck/lint/Node `494/494` files / `2,967/2,967` tests / build in `47.6 s`, `bundle-budget: passed`).
- Stage-2 (`origin/main @ 1cbdfb30d` merged): full browser `env -u CI pnpm check` executed on final PR head (`pnpm check passed on <short sha>` recorded on PR #7020).
