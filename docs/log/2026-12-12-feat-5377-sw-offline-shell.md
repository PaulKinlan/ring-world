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

- Pending local `sw.test.ts`, off-GPU `TURBO_FORCE=true pnpm check --strict --browser=none`, and `[chromium-slot]` full `TURBO_FORCE=true pnpm check --strict`.
