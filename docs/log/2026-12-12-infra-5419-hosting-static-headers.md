# 2026-12-12 — Wave A Slice 1: Selective `run_worker_first`, `_headers`, 103 Early Hints & Cron Diet (`#5419`)

- **Task / Issue:** `Refs #5419` (`infra(hosting,build): Wave A — selective run_worker_first + _headers, 103 Early Hints, turbo.json inputs, and sourcemap:'hidden'`)
- **Branch:** `antigravity/infra-5419-hosting-static-headers`
- **Role:** `render-post`

## What Was Built

1. **Accepted Decision Record (`docs/decisions/2026-12-12-infra-hosting-builds-and-ratchets.md`):**
   - Recorded Paul's 2026-12-12 accepted infrastructure decision covering Wave A (`#5419` selective static-asset offload, build-emitted `_headers` + 103 Early Hints, cron diet, Vite `sourcemap: 'hidden'`, root `turbo.json` inputs), Wave B (CI/quality ratchets), Wave C (R2 `assets.arcward.app` + Meshopt GLB), and Wave D (edge capabilities).
2. **Selective `run_worker_first` & Idle Cron Diet (`apps/collector/wrangler.jsonc`, `src/push/sender.ts`, `src/worker.ts`):**
   - Replaced `"run_worker_first": true` with the explicit Worker route allowlist (`"/"`, `"/r/*"`, `"/w/*"`, `"/day/*"`, `"/_/*"`, `"/admin"`, `"/admin/*"`, `"/mcp"`, `"/mcp/*"`, `"/health"`, `"/__*"`, `"/*.map"`, `"/assets/models/*.md"`) and `"not_found_handling": "none"` so existing static subresources (`/assets/*`, `/og/*`, PNG app icons, `/icon.svg`, `/manifest.webmanifest`, `/sw.js`) are served directly by Cloudflare Workers Static Assets with zero Worker invocations, while internal artifacts (`/__build-meta.json`, `/__early-hints.json`, `/__sourcemaps__/*`), source maps, and missing assets still route to `router.ts` for `404 JSON` (and clean SPA deep links fall back to `/`).
   - Reduced production push cron cadence from `* * * * *` to `*/5 * * * *` (`PUSH_CRON = '*/5 * * * *'`), cutting idle D1 cron triggers by `80%` (`1440/day -> 288/day`).
3. **Build-Emitted `_headers` & `__early-hints.json` (`apps/collector/scripts/build-for-deploy.mjs`, `src/early-hints.ts`, `src/router.ts`):**
   - Emits `apps/web/dist/_headers` with `Cross-Origin-Embedder-Policy: require-corp`, `Cross-Origin-Resource-Policy` (`same-origin` on app subresources/`/sw.js`, `cross-origin` on `/og/*` and PNG icons), `X-Content-Type-Options: nosniff`, `.ktx2`/`.glb` MIME types, immutable/manifest/SW `Cache-Control`, and prioritized RFC 9842 `Use-As-Dictionary` rules on core hashed JS/WASM chunks capped safely below Cloudflare's `100`-rule limit (`<= 50` dictionary rules).
   - Emits `apps/web/dist/__early-hints.json` from `dist/index.html`'s `<link rel="modulepreload">` / stylesheet tags; `router.ts` caches it per `Fetcher` and appends `Link` headers on `/` and `/r/*` HTML responses for Cloudflare 103 Early Hints while blocking public `/__early-hints.json` access (`404 JSON`).
4. **Docs (`docs/ops/cloudflare.md`):**
   - Updated cron documentation, Workers Builds watch-path exclusions (`tools/*`, `**/*.test.ts`), pnpm store caching guidance, and the `#5419` static routing / `_headers` / 103 Early Hints reference.
5. **Tests (`apps/collector/src/early-hints.test.ts`, `src/worker.test.ts`, `src/test/worker.ts`, `src/push/push.test.ts`):**
   - Verified Miniflare E2E parsing & serving of generated `_headers` rules, `Use-As-Dictionary`, 103 Early Hints `Link` headers, `wrangler.jsonc` route allowlist coverage, and `<= 100` rule cap enforcement.

## Verification

- Pending full uncached `TURBO_FORCE=true pnpm check --strict`.
