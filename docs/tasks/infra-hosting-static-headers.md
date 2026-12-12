---
id: infra-hosting-static-headers
title: "Selective run_worker_first allowlist, build-emitted _headers, 103 Early Hints, and idle cron diet"
milestone: M4
wave: 33
package: apps/collector
owns:
  - apps/collector/wrangler.jsonc
  - apps/collector/scripts/build-for-deploy.mjs
  - apps/collector/src/headers.ts
  - apps/collector/src/headers.test.ts
  - apps/collector/src/router.ts
  - apps/collector/src/worker.ts
  - apps/collector/src/worker.test.ts
  - apps/collector/src/push/sender.ts
  - apps/collector/src/early-hints.ts
  - apps/collector/src/early-hints.test.ts
  - docs/ops/cloudflare.md
depends_on: []
critical_path: true
size: M
design: [05-architecture.md, 08-performance-and-observability.md, 32-telemetry-privacy.md, 40-security-and-agent-threat-model.md]
---

## Goal

Cut billed Cloudflare Worker static-asset invocations by ~95%, shave cold-boot TTFB with 103 Early Hints `Link` headers, and reduce idle D1 scheduled-cron wakeups (umbrella `#5419`, Wave A). Replace `"run_worker_first": true` with an explicit dynamic/HTML route allowlist so Cloudflare Workers Static Assets serves `/assets/*`, `/og/*`, `/icon*`, `/manifest.webmanifest`, and `/sw.js` directly at zero Worker invocation cost while a build-emitted `apps/web/dist/_headers` file preserves exact COOP/COEP/CORP isolation, RFC 9842 `Use-As-Dictionary` rules, `immutable` caching, social-card cross-origin unfurling, and `/sw.js` `no-cache` update semantics.

## Consumes

- `apps/collector/wrangler.jsonc` (`assets.run_worker_first`, `triggers.crons`)
- `apps/collector/scripts/build-for-deploy.mjs` (`relocateSourceMaps`, `writeBuildMeta`, `webDist`)
- `apps/collector/src/headers.ts` (`securityHeaders`, `staticAssetHeaders`, `compressionDictionaryHeader`, `isStaticSubresourcePath`, `isPublicSocialAssetPath`, `withHeaders`)
- `apps/collector/src/router.ts` (`serveHtmlWithOgMeta`, `route`, `handleHashedViteAsset`, `handleSurfaceAsset`, `handleModelAsset`, `handlePublicSocialAsset`, `handleServiceWorkerAsset`)
- `apps/collector/src/worker.ts` (`scheduled`) and `apps/collector/src/push/sender.ts` (`PUSH_CRON`, `runDuePush`)
- `apps/collector/src/signal-fires/store.ts` (`purgeExpiredSignalFires`)

## Produces

- `apps/collector/wrangler.jsonc`:
  - `assets.run_worker_first` array: `["/", "/r/*", "/w/*", "/day/*", "/_/*", "/admin", "/admin/*", "/mcp", "/mcp/*", "/health", "/__sourcemaps__/*", "/__build-meta.json", "/*.map"]` (keeping private sourcemaps, build metadata, dynamic APIs, and OG-rewritten HTML behind the Worker while bypassing it for immutable static assets)
  - `triggers.crons`: `["*/5 * * * *", "0 * * * *"]`
- `apps/collector/scripts/build-for-deploy.mjs`:
  - `generateStaticHeaders(distDir: string): string` and `writeStaticHeaders(distDir: string): { path: string; ruleCount: number }` emitting `apps/web/dist/_headers` during deploy builds
  - `extractEarlyHintAssets(distDir: string): string[]` writing or embedding the hashed modulepreload entry manifest (e.g. `dist/__early-hints.json`, blocked publicly like `__build-meta.json`)
- `apps/collector/src/early-hints.ts`:
  - `EARLY_HINTS_META_PATH = '/__early-hints.json'`
  - `buildEarlyHintsLinks(paths: readonly string[]): string[]` emitting RFC 8288 `Link: </assets/...>; rel=modulepreload; as=script; crossorigin` headers (capped at top critical boot scripts/WASM, validated strictly against `/assets/*` with zero header-injection characters)
  - `loadEarlyHintsLinks(env: Pick<Env, 'ASSETS'>, origin: string): Promise<string[]>` with isolate-scoped cache
- `apps/collector/src/router.ts`:
  - Attaches `Link` Early Hints headers on `/` and `/r/*` HTML `GET`/`HEAD` responses in `serveHtmlWithOgMeta`
  - Blocks `EARLY_HINTS_META_PATH` publicly with 404 alongside `BUILD_META_ASSET_PATH`
- `apps/collector/src/push/sender.ts` & `apps/collector/src/worker.ts`:
  - `PUSH_CRON = '*/5 * * * *'` matching `wrangler.jsonc`
  - Hourly cron (`0 * * * *`) prunes expired telemetry rows (`reports`, `events`, `spans`, `hists`, `counts`, stale `errors`) using bounded retention cutoffs alongside `purgeExpiredSignalFires`
- `docs/ops/cloudflare.md`:
  - Documents selective `run_worker_first`, `_headers` generation, 103 Early Hints, `*/5` push cron + hourly telemetry pruning, and Workers Builds excluded watch paths (`tools/*`, `**/*.test.ts`) + pnpm store caching

## Steps

1. Write unit tests first in `apps/collector/src/early-hints.test.ts` and extend `apps/collector/src/headers.test.ts` and `apps/collector/src/worker.test.ts` covering:
   - Generated `_headers` syntax and exact rules for `/assets/*`, `/assets/surfaces/*`, `/assets/models/*`, `/og/*`, PNG icons (`/apple-touch-icon.png`, `/icon-192.png`, `/icon-512.png`, `/favicon-32.png`), `/icon.svg`, `/manifest.webmanifest`, and `/sw.js` (COEP `require-corp`, CORP `same-origin` vs `cross-origin` for social/icon paths, `X-Content-Type-Options: nosniff`, `Cache-Control: public, max-age=31536000, immutable` vs `no-cache` on `/sw.js`, and RFC 9842 `Use-As-Dictionary` rules matching `compressionDictionaryHeader()` for emitted hashed JS/WASM chunks).
   - Edge cases: `Vary: Cookie` is NEVER emitted on `/assets/*` or `/og/*`; missing `.map` and `/__sourcemaps__/*` stay Worker-guarded 404; `Link` headers reject control chars, traversal, and non-`/assets/` URLs.
   - `scheduled()` dispatches `runDuePush` on `'*/5 * * * *'` and executes bounded telemetry retention pruning on `'0 * * * *'`.
2. Implement `generateStaticHeaders` and `writeStaticHeaders` plus Early Hints manifest extraction in `apps/collector/scripts/build-for-deploy.mjs`, keeping parity with `apps/collector/src/headers.ts` (`compressionDictionaryHeader` rules and `staticAssetHeaders`).
3. Implement `apps/collector/src/early-hints.ts` and wire it into `serveHtmlWithOgMeta` and the public-route blocklist in `apps/collector/src/router.ts`.
4. Update `apps/collector/wrangler.jsonc` (`assets.run_worker_first` array and `triggers.crons`), `apps/collector/src/push/sender.ts` (`PUSH_CRON`), and `apps/collector/src/worker.ts` (hourly telemetry retention prune with bounded `DELETE` batches).
5. Update `docs/ops/cloudflare.md` with the new routing, `_headers`, Early Hints, cron cadence, and Workers Builds watch-path/cache guidance.
6. Run `pnpm --filter @arcward/collector test`, `node apps/collector/scripts/build-for-deploy.mjs` (verifying generated `apps/web/dist/_headers`), and `pnpm check --strict`.

## Definition of done

- `apps/collector/wrangler.jsonc` uses an explicit `run_worker_first` allowlist (no `"run_worker_first": true`) and `*/5 * * * *` push cron.
- `build-for-deploy.mjs` deterministically emits `apps/web/dist/_headers` with valid Cloudflare Pages/Workers `_headers` syntax preserving COOP/COEP/CORP, `Use-As-Dictionary`, `immutable` caching, social-card `cross-origin` CORP, and `/sw.js` `no-cache`.
- `/` and `/r/*` HTML responses emit RFC 8288 `Link` `rel=modulepreload` headers without adding latency (`loadEarlyHintsLinks` cached per isolate, `< 0.5 ms` overhead).
- `pnpm --filter @arcward/collector test` and `pnpm check --strict` pass; preview deployment verified for cross-origin isolation (`crossOriginIsolated === true`), `/og/home.jpg` unfurl headers, and `/sw.js` `no-cache`.
- Measurements (static asset rule count, Worker-bypassed asset paths, local build time) recorded in `docs/log/YYYY-MM-DD-infra-hosting-static-headers.md`.

## Out of scope

- Changing Vite sourcemap mode or Rolldown chunk splitting (`infra-vite-hidden-sourcemaps-chunks`).
- Moving `assets/surfaces/` or `assets/models/` to R2 (`infra-r2-media-and-sourcemaps-offload`).
- Live-edge post-deploy smoke CLI (`infra-live-edge-smoke-verifier`).
- Adding new Cloudflare R2/KV bindings or modifying Cloudflare dashboard build settings directly.
