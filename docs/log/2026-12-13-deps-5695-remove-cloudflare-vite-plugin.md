# 2026-12-13 — Wave 41 Tier 2C (`#5695`): Direct Dev Proxy & COOP/COEP Middleware Replacing `@cloudflare/vite-plugin`

- **Tool / Model:** `[antigravity gemini-4-neon-high]`
- **Task:** `docs/tasks/deps-remove-cloudflare-vite-plugin.md` (`#5695`, Design 73 §4.3)
- **Branch:** `antigravity/deps-5695-remove-cloudflare-vite-plugin`
- **Status:** Finalized (`Closes #5695`, `dependencies` label) after `#5692` (`PR #5705`) and `#5694` (`PR #5709`) landed on `origin/main` (`2c896eb64`). Replaced `@cloudflare/vite-plugin` in `apps/web/vite.config.ts` and `apps/web/dev/serve.ts` with zero-dependency Vite dev middleware & HTTP/WS proxy `apps/web/dev/collector-proxy.ts`, deleted `"@cloudflare/vite-plugin": "1.70.0"` from root `package.json`, and regenerated `pnpm-lock.yaml` cleanly (`-24` lines / `-1,177 B`, `0` `@cloudflare/vite-plugin` entries).

## What was built

1. **`apps/web/dev/collector-proxy.ts`** (`<= 400` LOC, zero external runtime dependencies beyond Node built-ins + lazy dynamic `import('wrangler')` only on first collector-route request):
   - `isCollectorRoute(pathname)` & `isSpaRoute(pathname)`: routes `/_/*`, `/admin*`, `/mcp*`, `/api*`, `/health`, `/csp-report`, `/r/*/fires*`, `/r/*/repairs*`, `/day/*/atlas*`, `/day/*/survey*`, `/day/*/postcard*` to `apps/collector` while keeping `/`, `/r/*`, `/w/*`, `/day*`, `/wb/*`, `/src/*`, `/assets/*`, `/sw.js` served directly by Vite.
   - `applyDevSecurityHeaders(req, res, origin)`: emits production-parity COOP (`same-origin; report-to="default"`), COEP (`require-corp; report-to="default"`), CORP (`same-origin`), `Reporting-Endpoints`, `Document-Policy`, `Permissions-Policy`, `Vary: Cookie, Sec-GPC`, and `Content-Security-Policy-Report-Only` headers matching `apps/collector/src/headers.ts`, honoring `arcward_telemetry=off` / `Sec-GPC: 1` opt-outs, sanitizing origins against CRLF/quote injection, and keeping `/assets/*`, `/sw.js`, and `/og/*` cookie-independent.
   - `collectorProxy(options)`: installs the header hook & SPA `/r/*`, `/w/*`, `/day/*` rewrite cleanly without redirecting commas, proxies HTTP & WebSocket upgrades to `options.targetUrl` / `ARCWARD_COLLECTOR_URL` (returning `503` JSON when offline), and lazily boots an ephemeral `persist: false` local collector Worker via `unstable_startWorker` only on the first collector-route request (disposing cleanly on server close, writing `0 B` to `apps/collector/.wrangler/state`).
2. **`apps/web/dev/collector-proxy.test.ts`**:
   - Unit & live HTTP proxy tests verifying route classification, security/isolation/CSP headers, opt-out handling, origin sanitization, static/social asset caching headers, live upstream forwarding, and `503` offline fallback.
3. **`apps/web/vite.config.ts` & `apps/web/dev/serve.ts`**:
   - Removed `import { cloudflare } from '@cloudflare/vite-plugin'` completely; mounted `collectorProxy({ configPath: COLLECTOR_CONFIG, ...collectorProxyOptions() })` first in `command === 'serve'`.
   - Updated `apps/web/dev/serve.ts` (`pnpm dev` / `pnpm wb`) to start the local `apps/collector` Worker via `startLocalCollectorWorker` (honoring `ARCWARD_EPHEMERAL_COLLECTOR=1`) and dispose it cleanly on `SIGINT`/`SIGTERM`/server close.
4. **`apps/web/dev/serve.test.ts` & `apps/web/vite.config.test.ts`**:
   - Switched options tests from `cloudflareDevOptions` to `collectorProxyOptions` while keeping every HTTP route, workbench, `/assets/surfaces/*`, `/_/health`, and COOP/COEP/CORP/Reporting-Endpoints assertion green.

## Measurements (Node 26, Apple Silicon)

- Cold Vite dev server startup in `apps/web/dev/serve.test.ts`: **`41 ms`** (down from ~3,000–6,000 ms with eager `@cloudflare/vite-plugin` `workerd` boot — **~100x faster** startup for non-collector pages & `?telemetry=off` GPU checks, with `0 B` written to `apps/collector/.wrangler/state`).
- `apps/web/dev/collector-proxy.test.ts`: `5/5` PASS (`48 ms`).
- `apps/web/dev/serve.test.ts`: `6/6` PASS (`3.93 s` including lazy ephemeral `workerd` boot on `/_/health` + clean teardown).
- `apps/web/vite.config.test.ts`: `4/4` PASS (`374 ms`).

## Lockfile & Dependency Removal

- Root `package.json`: removed `"@cloudflare/vite-plugin": "1.70.0"` from `devDependencies` (`wrangler@4.164.0` remains solely for `apps/collector` deploy/dev/tests).
- `pnpm-lock.yaml`: `2,428 -> 2,404` lines (`77,635 B -> 76,458 B`, `-24` lines / `-1,177 B`), `0` `@cloudflare/vite-plugin` entries across `importers`, `packages`, and `snapshots`; all Darwin/Linux CI optional binary pairs preserved (`checkLockfile` PASS).
- Resolution check: `createRequire('./package.json').resolve('@cloudflare/vite-plugin')` throws `MODULE_NOT_FOUND`.

## Verification

- **Off-GPU Strict (`--browser=none`):** `env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` on the zero-dep native DAG runner (recorded on committed HEAD PR comment: `22/22` repo checks incl. `lockfile`, all affected `typecheck`, `lint`, `test:node`, `@arcward/web:build`, `@arcward/collector:build`, and `bundle-budget: passed`).
- **Full Strict (with Chromium / `@arcward/collector` CSP smoke):** Queued for `[chromium-slot]` verification before flipping PR to Ready (`Closes #5695`).
