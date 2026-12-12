# Session log — #5377 Slice 2: Client-first offline app-shell fallback in `/sw.js`

**Date:** 2026-12-12
**Issue:** `#5377` (`Refs #5374`)
**Agent:** Antigravity Gemini (`render-sky`)
**Branch:** `antigravity/feat-5377-sw-offline-shell`

## Problem

Identified in `docs/reviews/2026-12-12-server-offload-and-offline-audit.md` (`Gap #1`):
`apps/web/src/sw.ts` cached hashed Vite bundles, `.glb` models, and terrain surface textures in `arcward-immutable-v1`, but classified all HTML navigations (`request.mode === 'navigate'`) as `'bypass'`. Consequently, reloading `/` or solo `/r/*` routes offline failed at the browser navigation layer even when every runtime script and WASM chunk was already cached locally.

## Changes

- **`apps/web/src/sw.ts`:**
  - Extended `SwRequestTier` with `'navigation'` for top-level `GET` navigations (`request.mode === 'navigate'`) targeting `/` or solo `/r/*` routes via `isShellNavigationPathname(pathname)`, strictly preserving `'bypass'` for `/api/`, `/_/`, `/admin/`, `/mcp`, `/health`, `/obs`, `/day/`, `/w/`, `/bench/`, `/sw.js`, `/r/:ring/fires*`, `/r/:ring/repairs*`, traversal/control-char paths, and non-navigation document fetches.
  - Added `isCoopCoepSafeShellResponse(response, origin)` verifying `200 OK`, non-opaque/error type, `text/html` content-type, valid `Cross-Origin-Opener-Policy: same-origin` & `Cross-Origin-Embedder-Policy: require-corp|credentialless` (parsing header tokens before `;` parameters such as `; report-to="default"`), valid CORP, no `no-store`, no `Set-Cookie`, and same-origin eligible final URL before caching.
  - Implemented Tier-3 Network-First `handleNavigation`: every online navigation fetches from network first (preserving fresh deploys, dynamic `/r/*` OG tags, COOP/COEP headers, and `Vary: Cookie, Sec-GPC`); valid `200 OK` responses (`<= 256 KiB` `SW_SHELL_MAX_BYTES`) refresh a single bounded shell entry (`${origin}/`) inside `buildCacheNameFor(buildId)` (`arcward-build-<buildId>`, already claimed in `save-registry/stores.ts` and purged across deploys by `purgeOldCaches`). When `fetch` rejects offline, `/sw.js` replays the cached COOP/COEP-verified shell for `/` and `/r/*` routes; non-200 or header-invalid online responses pass through uncached without overwriting any valid cached shell.
  - Updated `ARCWARD_SW_CLEAR` in `handleSwMessage` to also clear `buildCacheNameFor(buildId)`.
- **`apps/web/src/sw.test.ts`:**
  - Updated navigation classification tests and added unit coverage for `isCoopCoepSafeShellResponse`, online network-first freshness, COOP/COEP header guard before caching, non-200/oversize rejection, offline `/` & `/r/*` fallback, `/api/`/`/_/`/`/admin/`/`/mcp`/`/w/`/`/day/` strict bypass, cold offline error propagation, and `ARCWARD_SW_CLEAR` cleanup.

## Verification

- `pnpm --filter @arcward/web exec biome check src/sw.ts src/sw.test.ts`: PASS.
- `pnpm --filter @arcward/web run typecheck`: PASS.
- `pnpm --filter @arcward/web exec vitest run src/sw.test.ts src/offline-cache/offline-cache.test.ts`: `2/2` files, `23/23` tests PASS (`sw.test.ts` `11/11` in `21ms`, `offline-cache.test.ts` `12/12` in `33ms`).
- Off-GPU check (`30146df78`): `TURBO_FORCE=true pnpm check --strict --browser=none` -> `pnpm check passed on 30146df78 in 66 s` (`19/19` repo checks, `@arcward/web` lint `1377` / `tsc` / `vite build` `2836` modules / Node `363/363` `2219/2219`).
- Follow-up `found` issue filed: `#5412` (intermittent `Cannot connect to the server in 60 seconds` in Vitest browser orchestrator on `apps/web/src/flags/world-markings.browser.test.ts` during 4-worker full run; standalone run passed in `47ms`).
- Final `[chromium-slot]` `pnpm install --frozen-lockfile --prefer-offline && TURBO_FORCE=true pnpm check --strict` result on the ready commit is recorded on PR `#5388`.
