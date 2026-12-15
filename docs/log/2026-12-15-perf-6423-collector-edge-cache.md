# Log: perf(collector) POP cache + ETag on /_/benchmarks/summary, canonical OG cache, and single-fetch HTML (#6423)

- **Branch:** `antigravity/perf-6423-collector-edge-cache` (branched from `origin/main@395c605a6`)
- **Issue:** `#6423` (Refs `#5374`)
- **PR:** `#6425` (`Closes #6423`)
- **Role:** `[antigravity m4-bundle]`

## What changed

1. **Shared POP cache & weak ETag helpers (`apps/collector/src/lib/edge-cache.ts`):**
   - Extracted `getEdgeCache()`, `fnv1a64Hex()`, `matchesEtag()`, `matchEdgeCacheResponse()`, `putEdgeCacheResponse()`, and `respondJsonWithEdgeCache()` for shared use by `/_/og/card.png` and `/_/benchmarks/summary`.
2. **POP edge cache + weak `ETag` (`If-None-Match` -> `304`) on `/_/benchmarks/summary` (`apps/collector/src/routes/benchmarks-summary.ts`, `apps/collector/src/routes/benchmarks-summary-helpers.ts`):**
   - Keys `caches.default` canonically on `GET /_/benchmarks/summary?window=<7d|30d|90d>` after IP rate-limit enforcement, serves `HEAD` directly from cached `GET` without hitting D1 or Analytics Engine SQL, computes deterministic weak `ETag` (`W/"bs-..."`) over aggregated tiers/source/window/suppressed counts (timestamp-independent so unchanged data still yields `304` across `max-age=300` boundaries), and handles `If-None-Match` on both cache hits and misses.
3. **Canonical `OgRenderParams` cache keys & `HEAD` POP cache hit on `/_/og/card.png` (`apps/collector/src/og/route.ts`, `apps/collector/src/og/render-png.ts`):**
   - Added `canonicalOgCardUrl()` built strictly from sanitized `OgRenderParams` (`c,t,rad,w,star,atmo,ocean,seed,v`), eliminating cache misses from query parameter permutation or tracking params (`utm_*`, `fbclid`, etc.), and enabled `caches.default` hits on `HEAD` requests (avoiding full `~3.8-4.1 ms` `renderOgCardPng` CPU work on crawler `HEAD` probes).
   - Tightened solar-bloom bounds and ring-arch band fills in `render-png.ts` (bit-exact pixel output; warm CPU remains ~`3.8–4.1 ms` because `CompressionStream('deflate')` over `756 KB` scanlines dominates).
4. **Eliminated redundant `ASSETS.fetch` calls (`apps/collector/src/router.ts`, `apps/collector/src/static-assets.ts`):**
   - Memoized static `/og/<variant>.jpg` existence per `env.ASSETS` (`WeakMap<Fetcher, Map<string, boolean>>`) in `resolveLiveOgMeta`, eliminating `1` `ASSETS.fetch(HEAD)` round-trip per repeat `/`, `/r/*`, `/w/*`, `/day/*` HTML navigation.
   - Mapped `PUBLIC_HTML_PAGES` (`/changelog`, `/benchmarks`, `/legal/privacy`, `/legal/terms`) to fetch `${p}/` first (with `${p}/index.html` fallback), avoiding Wrangler Static Assets' trailing-slash `307/308` redirect + 2nd `ASSETS.fetch` in production.
5. **Tests:**
   - Added POP cache hit, `HEAD`, `ETag` / `If-None-Match` `304`, and rate-limit-first tests in `apps/collector/src/routes/benchmarks-summary.test.ts`.
   - Added canonical cache key + `HEAD` POP cache hit tests in `apps/collector/src/og/render-png.test.ts`.
   - Added static `/og/*.jpg` probe memoization and single-fetch `/benchmarks/` tests in `apps/collector/src/router.test.ts`.

## Checks
- Stage 1 off-GPU (`9e8c19725`, merged `origin/main@576a41bdf`): `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` -> `pnpm check passed on 9e8c19725 in 39 s` (`repo checks` `4.4 s`, `5/5` tasks `30.4 s`, `@arcward/collector:test:node` `86/86` files / `621/621` tests, `bundle-budget: passed`).
- Stage 2 full browser check (`pnpm check --strict`) executed on final merged `origin/main@ebd6e0ec3` head (see PR comment).
