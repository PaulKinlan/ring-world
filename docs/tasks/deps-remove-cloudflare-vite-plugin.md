---
id: deps-remove-cloudflare-vite-plugin
title: "Replace @cloudflare/vite-plugin in apps/web with a direct dev proxy & COOP/COEP middleware, severing miniflare/workerd/sharp from frontend builds"
milestone: M4
wave: 41
package: apps/web
owns:
  - apps/web/dev/collector-proxy.ts
  - apps/web/dev/collector-proxy.test.ts
  - apps/web/vite.config.ts
  - apps/web/vite.config.test.ts
  - apps/web/dev/serve.ts
  - apps/web/dev/serve.test.ts
  - package.json
  - pnpm-lock.yaml
depends_on: [deps-dedupe-workerd-and-shared-store]
critical_path: false
size: M
design: [73-lean-zero-dep-build-and-worktree-architecture.md, 08-performance-and-observability.md, 14-threads-and-workers.md]
---

## Goal

Remove `@cloudflare/vite-plugin@1.70.0` from `apps/web/vite.config.ts` and root `package.json` by replacing it with a small, clean Vite dev middleware & HTTP/WebSocket proxy (`apps/web/dev/collector-proxy.ts`) that preserves all COOP/COEP/CORP/Reporting-Endpoints/CSP-Report-Only headers and `/api`, `/admin`, `/_/`, `/mcp`, `/r/*/fires`, `/r/*/repairs`, and `/day/*/atlas` routing to `apps/collector` — completely severing the second `miniflare`/`workerd`/`sharp` chain from Vite frontend builds, Vitest route tests, and GPU checks, tracked in `#5695` (Wave 41 Tier 2C, dedicated `dependencies` PR per `AGENTS.md` Rule 5).

## Consumes

- `apps/web/vite.config.ts` (current `command === 'serve'` plugin list, `COLLECTOR_STATE`, `COLLECTOR_CONFIG`, `createRolldownChunkConfig`, `serviceWorker`)
- `apps/web/dev/serve.ts` (`migrateLocalDb`, `pnpm dev`, `pnpm wb`)
- `apps/web/dev/serve.test.ts` and `apps/web/vite.config.test.ts`
- `apps/collector/src/headers.ts` & `apps/collector/src/router.ts` (canonical header values and collector route prefixes)
- `docs/design/73-lean-zero-dep-build-and-worktree-architecture.md` (§1, §4.3)

## Produces

- `apps/web/dev/collector-proxy.ts` (`<= 600` LOC):
  - `isCollectorRoute(pathname: string): boolean`: matches `/_/*`, `/admin`, `/admin/*`, `/mcp`, `/mcp/*`, `/api`, `/api/*`, `/health`, `/r/*/fires*`, `/r/*/repairs*`, `/day/*/atlas*`, `/day/*/survey*`, `/day/*/postcard*`.
  - `applyDevSecurityHeaders(req, res, origin)`: emits exact dev COOP (`same-origin; report-to="default"`), COEP (`require-corp; report-to="default"`), CORP (`same-origin`), `Reporting-Endpoints` (`default="<origin>/_/reports"`), `Document-Policy`, `Permissions-Policy`, `Vary: Cookie, Sec-GPC`, and `Content-Security-Policy-Report-Only` headers matching `apps/collector/src/headers.ts` (honoring `arcward_telemetry=off` / `Sec-GPC: 1` and cookie-independent static subresource rules on `/assets/*` and `/sw.js`).
  - `collectorProxy(options?: CollectorProxyOptions): Plugin`:
    - Applies dev isolation/reporting headers on Vite-served responses (`/` , `/r/*`, `/w/*`, `/day/*`, `/wb/*`, `/src/*`, `/assets/*`, `/sw.js`) and handles SPA HTML rewrites for `/r/*`, `/w/*`, and `/day/*` cleanly without redirecting comma coordinates.
    - Proxies collector routes (both HTTP and WebSocket upgrades for `/_/presence/*`) to `options.targetUrl` (or `process.env.ARCWARD_COLLECTOR_URL`).
    - When no external `targetUrl` is configured (e.g., standalone `createServer({ configFile: 'apps/web/vite.config.ts' })` in `serve.test.ts` or `tools/bench/gpu-checks/walking-skeleton.ts`), **lazily** boots an ephemeral `persist: false` collector Worker via `wrangler`'s `unstable_startWorker` ONLY on the first request matching `isCollectorRoute(pathname)` and disposes it cleanly when Vite's HTTP server closes — so `?telemetry=off` GPU checks incur **0 ms** `workerd` boot and write **0 bytes** to `apps/collector/.wrangler/state`.
- `apps/web/dev/collector-proxy.test.ts`:
  - Unit tests verifying `isCollectorRoute`, header emission (default, telemetry opt-out cookie, `Sec-GPC: 1`, static subresource paths), SPA fallback rewriting, proxy forwarding, and lazy ephemeral worker teardown.
- `apps/web/vite.config.ts` & `apps/web/dev/serve.ts`:
  - Removes `import { cloudflare } from '@cloudflare/vite-plugin'` and replaces `cloudflare(...)` with `collectorProxy(...)`.
  - Updates `apps/web/dev/serve.ts` (`pnpm dev` / `pnpm wb`) to run `migrateLocalDb()`, start the local `apps/collector` Worker on `127.0.0.1:0` with `ENV: 'dev'` and `persist: COLLECTOR_STATE` (or `false` when `ARCWARD_EPHEMERAL_COLLECTOR=1`), pass its origin to `collectorProxy`, and call `worker.dispose()` cleanly on `SIGINT`/`SIGTERM`/server close.
- `apps/web/dev/serve.test.ts` & `apps/web/vite.config.test.ts`:
  - Preserves every end-to-end route, workbench, `/assets/surfaces/*`, `/_/health`, and COOP/COEP/CORP/Reporting-Endpoints assertion while testing `collectorProxyOptions` instead of `cloudflareDevOptions`.
- `package.json` & `pnpm-lock.yaml`:
  - Removes `"@cloudflare/vite-plugin": "1.70.0"` from root `package.json` `devDependencies` and regenerates `pnpm-lock.yaml` cleanly (`wrangler@4.164.0` remains solely for `apps/collector` deploy/dev/tests).

## Steps

1. Write unit tests first in `apps/web/dev/collector-proxy.test.ts` covering route classification (`/_/*`, `/admin*`, `/mcp*`, `/api*`, `/health`, `/r/*/fires*`, `/r/*/repairs*`, `/day/*/atlas*` vs Vite `/`, `/r/amber-hollow`, `/wb/*`, `/src/*`, `/assets/*`), exact COOP/COEP/CORP/Reporting-Endpoints headers, opt-out handling, and proxy forwarding.
2. Implement `apps/web/dev/collector-proxy.ts` (`<= 600` LOC, zero new dependencies).
3. Update `apps/web/vite.config.ts` and `apps/web/dev/serve.ts` to drop `@cloudflare/vite-plugin` and mount `collectorProxy()`.
4. Update `apps/web/dev/serve.test.ts` and `apps/web/vite.config.test.ts` to cover the new dev proxy while keeping all existing HTTP route/header/workbench/surface assertions green.
5. Ensure `#5692` is merged into `origin/main` (merge `origin/main` if staging in parallel), remove `"@cloudflare/vite-plugin": "1.70.0"` from root `package.json`, and run `pnpm install` to regenerate `pnpm-lock.yaml`.
6. Verify:
   - `pnpm --filter @arcward/web test:node` (including `dev/serve.test.ts`, `dev/collector-proxy.test.ts`, `vite.config.test.ts`).
   - `pnpm --filter @arcward/web build` and post-build `bundle-budget` ratchet (`apps/web/dist` unchanged).
   - `pnpm --filter @arcward/collector test:node` and `pnpm --filter @arcward/collector test:browser` (`scripts/csp.browser.mjs`).
   - `node tools/check/src/cli.ts` (`checkLockfile` retains all Linux CI optional twins).
   - `pnpm check --strict` passes cleanly.
7. Record cold `serve.test.ts` startup latency, lockfile delta, and verification results in `docs/log/YYYY-MM-DD-deps-remove-cloudflare-vite-plugin.md`.

## Definition of done

- `@cloudflare/vite-plugin` is completely removed from `package.json`, `pnpm-lock.yaml`, and `apps/web/vite.config.ts`.
- `pnpm dev`, `pnpm wb`, `apps/web/dev/serve.test.ts`, and `tools/bench/gpu-checks/walking-skeleton.ts` preserve COOP/COEP/CORP/Reporting-Endpoints headers and collector routing (`/api`, `/admin`, `/_/`, `/mcp`, etc.) without leaking `apps/collector/.wrangler/state` during tests or GPU checks.
- Production `apps/web` `vite build` output and `bundle-budget` ratchet pass with zero regressions, `apps/collector` deploy dry-run and CSP browser smoke pass, PR carries the `dependencies` label, and `pnpm check --strict` passes cleanly. (Dev server & dependency refactor — deployed production Worker serving is unchanged.)

## Out of scope

- Removing `wrangler` from `apps/collector` deploy, dry-run build, or Worker tests.
- Removing `yaml` (`#5693`) or `turbo` (`#5694`).
- Tier 3 `node:test` or CDP browser runner RFC (Design 73 §6).
