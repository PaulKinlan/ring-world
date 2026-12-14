# Work Log: Fix Live Prod Manifest Cache-Control, SW Network-First, and Auto-Heal Retry (`#5759`)

- **Author:** `[antigravity gemini-4-neon-high]`
- **Date:** 2026-12-13
- **Issue:** `#5759` (`Live prod crash: /assets/surfaces/manifest.json served with immutable Cache-Control + SW SWR, breaking returning users on 19-surface deploy`)
- **Branch:** `antigravity/fix-5759-manifest-cache-control`

## Root Cause

Returning browsers failed on the 19-surface deploy (`6aad9cc57073`) with `Error: surface manifest: missing required surface "builder-alloy-plate"` due to three compounding caching bugs:

1. **Cloudflare `_headers` header concatenation (`apps/collector/scripts/build-for-deploy.mjs`):** `/assets/*` set `Cache-Control: public, max-age=31536000, immutable` and later manifest rules set `Cache-Control: public, max-age=300` without detaching the inherited header via `! Cache-Control`, yielding `public, max-age=31536000, immutable, public, max-age=300`.
2. **Service Worker Stale-While-Revalidate (`apps/web/src/sw.ts`):** `arcward-manifests-v1` persisted across deploys and returned stale manifests immediately while background revalidation hit the 1-year `immutable` HTTP cache.
3. **No stale-schema retry (`packages/render/src/terrain/materials/library.ts`):** `startStreaming` failed permanently when `parseSurfaceManifest()` rejected a stale cached manifest.

## Changes Made

- **`apps/collector/scripts/build-for-deploy.mjs` & `apps/collector/src/early-hints.test.ts`:**
  - Emit `! Cache-Control` followed by `Cache-Control: public, max-age=300, must-revalidate` for all 4 unhashed manifests (`/assets/surfaces/manifest.json`, `/assets/models/manifest.json`, `/assets/models/fauna/manifest.json`, `/assets/flora/fronds/manifest.json`).
  - Added unit test assertions for all 4 manifest `_headers` blocks (total rule count stays well under Cloudflare's 100-rule cap).
- **`apps/web/src/sw.ts`, `apps/web/src/sw.test.ts`, `apps/web/src/sw.browser.test.ts`:**
  - Added `/assets/models/fauna/manifest.json` and `/assets/flora/fronds/manifest.json` to `MANIFEST_PATHS`.
  - Switched Tier 2 `manifest` handling from Stale-While-Revalidate to **Network-First with `{ cache: 'no-cache' }`**, updating `arcward-manifests-v1` on valid 200 responses and falling back to validated cache only on offline/network errors or non-OK responses.
  - Updated `sw.test.ts` to assert `{ cache: 'no-cache' }`, immediate v2 delivery on deploy update, and offline fallback to cached v2.
- **`packages/render/src/terrain/materials/manifest.ts`, `library.ts`, & `materials.test.ts`:**
  - Added `fetchSurfaceManifest()` (called by `startStreaming` in `library.ts`): when `parseSurfaceManifest()` throws on an HTTP 200 `manifest.json` response, retries once with `?s=${SURFACE_COUNT}` (or `&s=${SURFACE_COUNT}`) and `{ signal, cache: 'reload' }`, bypassing both already-pinned `immutable` browser caches and old Service Workers (whose query-string bypass skips `?s=19`).
  - Added a unit test simulating a stale 13-surface manifest healing via the `?s=19` `{ cache: 'reload' }` retry.
