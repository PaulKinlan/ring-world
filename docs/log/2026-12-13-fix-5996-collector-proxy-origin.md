# 2026-12-13 — `fix-5996-collector-proxy-origin`: Normalize Same-Host `Origin` in Vite Collector Proxy (`#5996`)

- **Issue:** Closes #5996 (`found`, `bug`, `size-S`)
- **Scope:** Strictly `apps/web/dev/collector-proxy.ts`, `apps/web/dev/collector-proxy.test.ts`, and this log file. Zero changes to production assets, `apps/collector`, `packages/core`, or `pnpm-lock.yaml`.

## Root Cause

`apps/web/dev/collector-proxy.ts` starts local `apps/collector` on `127.0.0.1:<random_port>` and proxies HTTP (`proxyHttpRequest`) and WebSocket upgrade (`proxyWebSocketUpgrade`) traffic from `http://localhost:5173`. Both functions rewrote `Host` to `target.host` while leaving the browser's `Origin: http://localhost:5173` header untouched, causing `apps/collector`'s same-origin checks (`withWorldActor` and `presence-do/route.ts`) to reject local `/_/w/` `POST /ops`, `POST /edits`, `/presence/ws`, and `/shard/:rs/:ru/ws` upgrades with `403 forbidden_origin`.

## Fix

- Added `rewriteProxiedOrigin(req, target)` in `apps/web/dev/collector-proxy.ts`: parses `Origin` and only rewrites it to `target.origin` when BOTH `parsedOrigin.protocol` matches the proxy's incoming protocol (`x-forwarded-proto` / socket encryption) AND `parsedOrigin.host` matches `req.headers.host` (case-insensitive).
- Foreign origins, wrong ports, protocol downgrades, malformed URLs, and `Origin: null` all return `null` and keep their original `Origin` header untouched so `apps/collector` still enforces `403` rejections cleanly.
- Applied identically in `proxyHttpRequest` and `proxyWebSocketUpgrade`.

## Verification

- Added HTTP + raw WebSocket upgrade unit/proxy tests in `apps/web/dev/collector-proxy.test.ts` verifying same-host `localhost` normalization and `403` enforcement for foreign origins, wrong ports, proto mismatches, and `Origin: null`.
- Off-GPU strict check (`env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`, `0` Chromium) recorded in PR comment.
