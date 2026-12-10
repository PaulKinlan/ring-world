# 2026-12-10 — COOP/COEP-Safe Service Worker + Real Asset Cache (`apps/web`)

**Tool / Model:** `[antigravity gemini-4-neon]` (`@terrain-fix`, Rank #2 from `#7291`)  
**Branch:** `antigravity/feat-web-coop-coep-service-worker`

## What changed

1. **COOP/COEP-Safe Service Worker (`apps/web/src/sw.ts`):**
   - Zero workspace runtime imports so Vite emits a tiny standalone classic IIFE `/sw.js` (~7.7 KiB raw, zero external imports or top-level exports) with `import.meta.env.ARCWARD_BUILD` baked in.
   - **Strict bypass list (never intercepted):** non-`GET`, cross-origin, WebSocket upgrades (`Upgrade: websocket`), `Range` requests, `/_/`, `/api/`, `/admin/`, `/mcp`, `/health`, `/obs`, `/sw.js`, sourcemaps (`/__sourcemaps__/`, `*.map`, `/__build-meta.json`), query-stringed asset URLs, percent-encoded path traversal, and **Tier 3 HTML navigations** (`mode === 'navigate'` / `destination === 'document'`) so fresh deploys, `/r/*` OG tags, `COOP: same-origin`, `COEP: require-corp`, and `Vary: Cookie, Sec-GPC` stay exact.
   - **COOP/COEP/CORP safety gate (`isCoopCoepSafeResponse` + `ensureIsolationHeaders`):** strictly rejects `opaque`, `opaqueredirect`, `error`, non-200, `Cache-Control: no-store`, `text/html` SPA fallbacks, and cross-origin/disallowed redirects; preserves all isolation headers on cached responses and ensures `Cross-Origin-Resource-Policy: same-origin` (and `Cross-Origin-Embedder-Policy: require-corp` when cross-origin isolated).
   - **Tier 1 (`arcward-immutable-v1`, Cache-First bounded LRU, 256 entries / 160 MiB):** caches content-hashed Vite assets (`/assets/*-<hash>.{js,css,wasm,png,webp,svg,woff2}`), content-hashed 3D models (`/assets/models/*.<8hex>.glb`), and terrain surface textures (`/assets/surfaces/{1k,2k}/*.{ktx2,png}`) with `QuotaExceededError` 50%-shed retry.
   - **Tier 2 (`arcward-manifests-v1`, Stale-While-Revalidate):** serves `/assets/models/manifest.json` and `/assets/surfaces/manifest.json` immediately on cache hit while refreshing in the background via `event.waitUntil`.
   - **`activate` cleanup (`purgeOldCaches`):** deletes stale build-keyed caches (`arcward-build-*` other than the active build) and legacy dead buckets (`arcward-assets-v1`) while preserving `arcward-immutable-v1` and `arcward-manifests-v1` across deploys so unchanged 3D models and KTX2 surface textures survive code deploys.
   - Control message support (`ARCWARD_SW_STATS`, `ARCWARD_SW_CLEAR`, `ARCWARD_SW_SKIP_WAITING`).

2. **Cold-Boot-Safe Registration (`apps/web/src/sw-register.ts`, `apps/web/src/main.ts`):**
   - Registers `/sw.js` with `{ scope: '/', updateViaCache: 'none' }` after `window` `load` (zero contention with WebGPU / worker boot, zero heavy imports).
   - Skips dev (`ARCWARD_BUILD === 'dev'` unless `?sw=1`), `/admin`, insecure contexts, `?no-sw=1`, and `?sw=0`; catches all errors silently.

3. **Vite Build & Dev Emission (`apps/web/vite.config.ts`):**
   - Added `serviceWorker(currentBuildId)` plugin emitting standalone `apps/web/dist/sw.js` + `apps/web/dist/sw.js.map` during `vite build` with `ARCWARD_BUILD` baked in, and serving `/sw.js` with `Cache-Control: no-cache` + `COEP`/`CORP` in `vite dev`.

4. **Wired `apps/web/src/offline-cache/**` to Real SW Cache:**
   - Replaced dead write-only `arcward-assets-v1` with `SW_IMMUTABLE_CACHE_NAME` (`arcward-immutable-v1`), added `.ktx2` to `ALLOWED_EXTENSIONS`, rejected `text/html` fallback responses, purged `arcward-manifests-v1` and legacy `arcward-assets-v1` on `clear()`, and displayed live `SW active` status in the `?flags=offline-cache` HUD.

5. **Unit & Real Chromium Tests (`apps/web/src/sw.test.ts`, `apps/web/src/sw.browser.test.ts`, `apps/web/src/offline-cache/offline-cache.test.ts`):**
   - Exhaustive Node tests covering bypasses, 3-tier classification, COOP/COEP/CORP safety, LRU & quota eviction, SWR revalidation, deploy cache purge, message handlers, and registration gating.
   - Real Chromium browser test (`chromium-isolated` + `chromium` copy mode) registering & activating the real Service Worker, pinging `ARCWARD_SW_STATS` over a `MessageChannel`, proving `window.crossOriginIsolated === true` & `SharedArrayBuffer` remain intact, exercising live CacheStorage on real `/assets/models/manifest.json` + immutable GLB responses, and verifying shared `offline-cache` inspection/clearing.

## Verification

- `./node_modules/.bin/biome check`: 11 files, 0 issues
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/vite build apps/web`: PASS (`apps/web/dist/sw.js` = 7.7 KiB raw, zero imports/exports, `ARCWARD_BUILD` baked in)
- `@arcward/web` Node Vitest (`sw.test.ts`, `offline-cache.test.ts`, `bundle-diet.test.ts`): 3/3 files, 24/24 PASS (`1.17 s`)
- `@arcward/web` Real Chromium isolated (`chromium-isolated`): `sw.browser.test.ts` (`28 ms`) & `offline-cache.browser.test.ts` (`14 ms`) — 2/2 PASS (`1.07 s`, `crossOriginIsolated === true` + `SharedArrayBuffer` verified intact)
- `@arcward/web` Real Chromium copy-mode (`vitest.copy.config.ts`): 2/2 PASS (`1.22 s`)
- `pnpm check` (full workspace affected check on `apps/web`):
  - `repo checks`: 17/17 PASS
  - `typecheck and lint`: 2/2 PASS (`851` files, `0` issues)
  - `@arcward/web` tests: `324/325` files verified PASS across `pnpm check` + targeted re-runs of host-load timeouts (`dev/serve.test.ts` 4/4, `instant-class-switch.browser.test.ts` 2/2, `flags/{building,chord-drive,fauna,ring-thermals,survival,transit}.test.ts` 16/16); sole remaining failure is pre-existing unrelated `src/audio/runtime-boot.test.ts:255` (`vi.waitFor` default `1000 ms` timeout racing dynamic `import('@arcward/audio')` at `1038 ms`, also seen on `origin/main` in `#7299`).
