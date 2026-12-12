# 2026-12-12. Infrastructure Hosting, Static-Asset Offload, Build Speed, and Repo Ratchets (`#5419`)

- Status: accepted
- Date: 2026-12-12
- Decided by: Paul

## Context

Arcward's `apps/collector` Worker previously configured `"run_worker_first": true` in `apps/collector/wrangler.jsonc`, forcing every immutable JavaScript chunk, WASM module, surface texture, GLB mesh, icon, and Service Worker request through a billed User Worker isolate just to attach static security/caching headers. At the same time, the Vite/deploy pipeline ran a redundant `sourcemap: true` rewrite pass across ~990 JS files, root `turbo.json` listed `assets/surfaces/**` and `assets/models/**` in `globalDependencies`, the idle push cron fired every minute (`* * * * *`), and large static mesh/texture libraries (`assets/models/`, `assets/surfaces/`) lived inside the app asset bundle.

## Decision

Adopt the four-wave infrastructure, hosting, build-speed, and ratchet roadmap:

- **Wave A (`#5419` — Immediate Cloudflare & Build Efficiency, zero new bindings):**
  1. Replace `"run_worker_first": true` with an explicit dynamic/HTML route allowlist (`"/"`, `"/r/*"`, `"/w/*"`, `"/day/*"`, `"/_/*"`, `"/admin"`, `"/admin/*"`, `"/mcp"`, `"/mcp/*"`, `"/health"`, `"/__*"`, `"/*.map"`, `"/assets/models/*.md"`) and `"not_found_handling": "none"`, offloading existing static subresources (`/assets/*`, `/og/*`, PNG icons, `/icon.svg`, `/manifest.webmanifest`, `/sw.js`) directly to free Cloudflare Workers Static Assets.
  2. Emit `apps/web/dist/_headers` during `apps/collector/scripts/build-for-deploy.mjs` preserving COEP (`require-corp`), CORP (`same-origin` on static subresources/SW, `cross-origin` on `/og/*` and PNG icons), `X-Content-Type-Options: nosniff`, immutable/no-cache rules, and RFC 9842 `Use-As-Dictionary` rules on core hashed JS/WASM chunks (capped strictly below Wrangler's `100`-rule `_headers` limit).
  3. Emit `apps/web/dist/__early-hints.json` from `index.html`'s `<link rel="modulepreload">` boot chunks and attach `Link` headers in `apps/collector/src/router.ts` so Cloudflare sends HTTP `103 Early Hints` on `/` and `/r/*` HTML responses.
  4. Reduce the push notification cron from `* * * * *` to `*/5 * * * *` and keep hourly expired-state pruning active.
  5. Switch Vite `build.sourcemap` to `'hidden'`, deduplicate shared worker chunks, scope `assets/surfaces/**` & `assets/models/**` out of root `turbo.json` `globalDependencies` into affected packages, and document Cloudflare Workers Builds excluded watch paths (`tools/*`, `**/*.test.ts`) + pnpm store caching in `docs/ops/cloudflare.md`.

- **Wave B (CI/Quality Ratchets):** Split Chromium test jobs cleanly, enforce strict chunk budgets, and fail fast on asset/bundle regressions.

- **Wave C (R2 Public Asset Bucket `assets.arcward.app` + Meshopt GLB Compression):** Move large static terrain surfaces and 3D GLB models (with Meshopt compression) to a dedicated CORS/CORP-configured public R2 origin `assets.arcward.app`, trimming `dist/` deploy payloads and enabling multi-year edge caching.

- **Wave D (Optional Edge Capabilities):** Evaluate Durable Objects / WebSocket hibernation / Cache API optimizations once client-first `TransportAdapter` (`docs/design/65-client-first-layering-and-transport.md`) progresses.

## Consequences

- ~95% of HTTP requests (all static JS, CSS, WASM, KTX2, GLB, icons, `/og/*`, and `/sw.js` fetches) bypass User Worker invocations completely while keeping full `crossOriginIsolated` (`COEP: require-corp` + `CORP`) semantics via `_headers`.
- Core boot scripts begin downloading ahead of HTML body arrival via Cloudflare 103 Early Hints.
- Idle cron D1 wakeups drop by `80%` (`1440/day -> 288/day`).
- Subsequent Wave A PRs (`vite.config.ts` `sourcemap: 'hidden'` + Rolldown chunking, root `turbo.json` `globalDependencies`) and Wave B/C PRs execute cleanly in isolated slices referencing this decision.
