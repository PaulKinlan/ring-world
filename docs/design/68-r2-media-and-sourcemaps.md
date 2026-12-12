# 68 · R2 Public Media Offload and Private Sourcemaps

Status: Proposed cutover architecture & collector implementation (`#5451`, Wave 34, parent `#5421`).

> [!IMPORTANT]
> Cloudflare R2 bucket creation, 30-day lifecycle rules, custom domain attachment (`assets.arcward.app`), and live `r2_buckets` bindings in `apps/collector/wrangler.jsonc` are **explicitly gated on Paul's confirmation**. Everything in code (`sync-r2-assets.mjs --dry-run`, `createR2MapStore`, `createCompositeMapStore`) runs safely with zero live Cloudflare mutations until cutover.

## 1. Why Offload Media and Sourcemaps to R2

1. **Public binary media (~135 MB total):**
   - `assets/surfaces/` (~85.5 MB of 1k/2k `.ktx2`, `.png`, `manifest.json`) and `assets/models/` (~50.4 MB of `.glb` meshes + `manifest.json`) currently live inside Workers Static Assets alongside the app bundle.
   - Moving immutable content-addressed copies to a dedicated public R2 bucket behind **`assets.arcward.app`** (zero R2 egress fees) keeps static asset deploys slim, eliminates duplicate asset storage across previews, and supports permanent immutable caching.
2. **Private client `.map` files:**
   - Vite builds emit hidden `.map` files relocated to `dist/__sourcemaps__/` by `apps/collector/scripts/build-for-deploy.mjs` (`isBlockedSourceMapPath` already blocks public `404` access).
   - Moving private sourcemaps to a dedicated non-public R2 bucket keyed by `sourcemaps/<buildId>/<scriptPath>.map` with a **30-day object lifecycle expiration** keeps deploy bundles small while letting the collector resolve historical build stack traces across deploys.

## 2. Bucket Layouts & Required HTTP Headers

### Public Media Bucket (`arcward-media` -> `https://assets.arcward.app`)

| Key Pattern | Content-Type | Cache-Control | COEP / CORS Headers |
| --- | --- | --- | --- |
| `surfaces/<sha256>/<rel>.ktx2` | `image/ktx2` | `public, max-age=31536000, immutable` | `Cross-Origin-Resource-Policy: cross-origin`, `Access-Control-Allow-Origin: *`, `X-Content-Type-Options: nosniff` |
| `surfaces/<sha256>/<rel>.png` | `image/png` | `public, max-age=31536000, immutable` | Same as above |
| `models/<sha256>/<rel>.glb` | `model/gltf-binary` | `public, max-age=31536000, immutable` | Same as above |
| `<prefix>/<sha256>/manifest.json` | `application/json; charset=utf-8` | `public, max-age=31536000, immutable` | Same as above |

Because `arcward.app` enforces `Cross-Origin-Embedder-Policy: require-corp`, cross-origin fetches from `https://assets.arcward.app` **must** carry both `Cross-Origin-Resource-Policy: cross-origin` and `Access-Control-Allow-Origin: *` (`X-Content-Type-Options: nosniff`). `apps/collector/scripts/sync-r2-assets.mjs` attaches these headers automatically via `r2HeadersForAsset`.

### Private Sourcemap Bucket (`arcward-sourcemaps`, NO custom domain / NO public access)

- **Key layout:** `sourcemaps/<buildId>/<scriptPath>.map` (for example, `sourcemaps/4e62c3283/assets/main-abc12345.js.map`).
- **Headers:** `Content-Type: application/octet-stream`, `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`.
- **Retention:** 30-day R2 lifecycle expiration rule deleting stale build maps automatically.
- **Worker binding contract:** Optional `SOURCEMAPS_R2?: R2Bucket` on `Env` (`apps/collector/src/env.ts`).

## 3. Collector Lazy R2 Loader & Zero-Regression Fallback

`apps/collector/src/sourcemaps/r2-store.ts` (exported from `apps/collector/src/sourcemaps/index.ts`) provides:

- `r2MapKey(buildId, scriptPathname)`: enforces strict `buildId` (`[A-Za-z0-9][A-Za-z0-9._-]{0,127}`, rejecting slashes, `%`, and `..`) and delegates path validation + 3-pass traversal decoding + `.js`/`.mjs`/`.cjs` enforcement to `privateMapPath(scriptPathname)`.
- `createR2MapStore(bucket, buildId, opts?)`: per-isolate bounded-LRU store (`DEFAULT_MAX_CACHED_MAPS = 32`, `DEFAULT_MAX_MAP_BYTES = 16 MiB`). Rejects oversized objects via `obj.size > maxMapBytes` **before** calling `obj.arrayBuffer()`, caches negative misses (`null`), and isolates R2 read exceptions cleanly to `null`.
- `createCompositeMapStore({ r2, buildId, assets, origin, storeOpts })`: queries `createR2MapStore` when `SOURCEMAPS_R2` and a valid `buildId` are available, and falls back transparently to `createAssetsMapStore(assets, origin)` whenever `SOURCEMAPS_R2` is unset or returns `null`.

## 4. Content-Addressed Sync CLI (`apps/collector/scripts/sync-r2-assets.mjs`)

- Plain Node ESM (zero external dependencies), defaulting to **`--dry-run`**:
  - `node apps/collector/scripts/sync-r2-assets.mjs --dry-run` (scans `assets/surfaces` and `assets/models`, outputs SHA-256 keys and byte totals without touching Cloudflare).
  - `node apps/collector/scripts/sync-r2-assets.mjs --upload --mode media --bucket arcward-media --manifest .cache/r2-media-manifest.json`
  - `node apps/collector/scripts/sync-r2-assets.mjs --upload --mode sourcemaps --build-id <sha> --bucket arcward-sourcemaps`

## 5. Paul's Cloudflare Cutover Checklist (Out of Scope Until Confirmed)

1. Confirm bucket names and create both buckets in Cloudflare:
   - `wrangler r2 bucket create arcward-media`
   - `wrangler r2 bucket create arcward-sourcemaps`
2. Attach custom domain **`assets.arcward.app`** to `arcward-media` in the Cloudflare Dashboard (R2 -> `arcward-media` -> Settings -> Custom Domains) with CORS allowing `GET`/`HEAD` from `https://arcward.app` and `https://*.workers.dev`.
3. Configure a **30-day object expiration lifecycle rule** on `arcward-sourcemaps` prefix `sourcemaps/`.
4. Run initial sync (`--dry-run` first, then `--upload`) for `assets/surfaces/` and `assets/models/`.
5. Add optional `[[r2_buckets]]` binding `SOURCEMAPS_R2` to `apps/collector/wrangler.jsonc` (`prod` + `previews`) and wire `SOURCEMAPS_R2` into `createCompositeMapStore` in a follow-up cutover PR, then update `apps/web` asset base URLs in a separate gated PR.
