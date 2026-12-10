# 2026-12-10 — Collector Static Asset Caching & COOP/COEP Header Split

**Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
**Branch:** `antigravity/perf-collector-static-asset-caching`

## Summary
Splits document-level isolation/reporting headers from cookie-independent static subresource & worker script headers in `apps/collector`, and adds explicit `immutable` caching for content-hashed Vite `/assets/*` bundles plus `no-cache` for `/sw.js` and HTML navigations.

## Changes
1. **`apps/collector/src/headers.ts`:**
   - Added `isStaticSubresourcePath(pathname)` matching `/assets/*` (Vite hashed bundles, `/assets/models/*`, `/assets/surfaces/*`), `/icon.svg`, `/manifest.webmanifest`, and `/sw.js`.
   - Added `staticAssetHeaders(mode)` emitting `Cross-Origin-Embedder-Policy(-Report-Only): require-corp`, `Cross-Origin-Resource-Policy: same-origin`, and `X-Content-Type-Options: nosniff` while omitting `Vary: Cookie, Sec-GPC`, `Cross-Origin-Opener-Policy`, `Reporting-Endpoints`, and `Document-Policy` on successful non-HTML static subresource responses so Cloudflare CDN and browser caches never fragment or bypass on cookie state.
   - Added 101 WebSocket passthrough guard in `withHeaders()` and `Cache-Control: no-cache` fallback for successful HTML document responses when no explicit `Cache-Control` header is already set.
2. **`apps/collector/src/router.ts`:**
   - Added `handleHashedViteAsset` setting `Cache-Control: public, max-age=31536000, immutable` on content-hashed Vite `/assets/*-<hash>.{js,css,wasm,png,webp,svg,woff2}` assets (including 304 responses) and returning 404 JSON instead of SPA `index.html` for missing hashed chunks.
   - Added `handleServiceWorkerAsset` serving `/sw.js` with `Cache-Control: no-cache` and returning 404 JSON instead of SPA `index.html` when absent.
   - Added `withNoCacheHtml` ensuring HTML document navigations (`/`, `/r/*`, `/w/*`, `/bench/phone/`) emit `Cache-Control: no-cache` unless already set.
3. **`apps/collector/src/headers.test.ts`, `apps/collector/src/worker.test.ts`, `apps/collector/src/test/worker.ts`:**
   - Added unit and end-to-end Miniflare Worker tests verifying HTML navigations, content-hashed Vite `.js`/`.css`, `/assets/models/*`, `/assets/surfaces/*`, `/sw.js`, `/icon.svg`, and `/manifest.webmanifest` across cache-control, isolation (`COEP`/`CORP`), and absence of `Vary: Cookie`.

## Verification
- `./node_modules/.bin/biome check apps/collector/src`: 94 files, 0 issues.
- `./node_modules/.bin/tsc -p apps/collector/tsconfig.json --noEmit`: 0 errors.
- `node tools/check/src/cli.ts`: 17/17 PASS.
- `./node_modules/.bin/vitest run --root apps/collector`: 34/34 files, 278/278 PASS (`72.27 s`, including live `workerd + D1` E2E suites `worker.test.ts`, `worker-prod.test.ts`, `admin-worker.test.ts`).
- `wrangler deploy --config apps/collector/wrangler.jsonc --dry-run`: PASS (`Total Upload: 2115.18 KiB / gzip: 510.19 KiB`, `721` assets).
