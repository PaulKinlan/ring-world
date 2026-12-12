---
id: infra-r2-media-and-sourcemaps-offload
title: "R2 content-addressed media sync script and lazy private R2 sourcemap loader"
milestone: M4
wave: 34
package: apps/collector
owns:
  - docs/design/67-r2-media-and-sourcemaps.md
  - apps/collector/scripts/sync-r2-assets.mjs
  - apps/collector/scripts/sync-r2-assets.test.ts
  - apps/collector/src/sourcemaps/**
depends_on: [infra-hosting-static-headers]
critical_path: false
size: M
design: [05-architecture.md, 08-performance-and-observability.md, 32-telemetry-privacy.md, 40-security-and-agent-threat-model.md]
---

## Goal

Prepare Arcward to offload ~135 MB of immutable binary media (`assets/surfaces/` ~85.5 MB and `assets/models/` ~50.4 MB) to Cloudflare R2 (`assets.arcward.app`, zero egress fees) and move private client `.map` files out of Workers Static Assets into a private R2 bucket (`sourcemaps/<buildId>/...`, 30-day lifecycle expiry) read lazily by the collector (umbrella `#5421`, Wave C). Deliver the design specification, a dry-runnable content-addressed R2 upload sync script, and a lazy bounded-LRU R2 `SourceMapStore` with automatic fallback to `env.ASSETS` whenever optional `env.SOURCEMAPS_R2` is unset — explicitly documenting that Cloudflare R2 bucket creation and `assets.arcward.app` custom-domain attachment wait for Paul's Cloudflare confirmation.

## Consumes

- `apps/collector/src/sourcemaps/store.ts` (`SourceMapStore`, `createAssetsMapStore`, `privateMapPath`, `isBlockedSourceMapPath`, `DEFAULT_MAX_CACHED_MAPS`, `DEFAULT_MAX_MAP_BYTES`)
- `apps/collector/src/sourcemaps/index.ts`, `map.ts`, `resolve.ts`, `frames.ts`
- `apps/collector/src/env.ts` (`R2Bucket`, `R2ObjectBody`, `Env`)
- `assets/surfaces/manifest.json` and `assets/models/manifest.json` (read-only schema reference)

## Produces

- `docs/design/67-r2-media-and-sourcemaps.md`:
  - Complete architecture & cutover runbook covering:
    - Public media bucket layout (`surfaces/<sha256>/<rel>`, `models/<sha256>/<rel>`), required HTTP metadata (`Cross-Origin-Resource-Policy: cross-origin`, `Access-Control-Allow-Origin: *`, `Cache-Control: public, max-age=31536000, immutable`, `X-Content-Type-Options: nosniff`, exact `Content-Type` for `.ktx2`, `.png`, `.glb`, `.json`), and COEP `require-corp` compatibility.
    - Private sourcemap bucket layout (`sourcemaps/<buildId>/<scriptPath>.map`), 30-day R2 object lifecycle rule, Worker `SOURCEMAPS_R2` binding contract, and fallback to `env.ASSETS`.
    - Explicit Cloudflare dashboard/Wrangler checklist requiring Paul's confirmation before creating buckets, setting lifecycle rules, or attaching `assets.arcward.app`.
- `apps/collector/scripts/sync-r2-assets.mjs` & `apps/collector/scripts/sync-r2-assets.test.ts`:
  - Plain Node ESM script (zero extra dependencies) exporting `planR2Sync(opts)` and `runR2Sync(opts)`:
    - Computes deterministic SHA-256 content hashes for `assets/surfaces/**` and `assets/models/**` (and optional `dist/__sourcemaps__/**` keyed by `<buildId>`).
    - Supports `--dry-run` (default safe mode printing diff/byte summary without touching Cloudflare), `--bucket <name>`, `--mode media|sourcemaps`, `--build-id <id>`, and `--manifest <path>` for incremental skipping of already-uploaded objects.
    - Assigns exact `Content-Type`, `Cache-Control`, `CORP` / CORS metadata per asset type (`image/ktx2`, `image/png`, `model/gltf-binary`, `application/json`, `application/octet-stream` for private sourcemaps) and validates zero path traversal.
- `apps/collector/src/sourcemaps/r2-store.ts` (exported from `apps/collector/src/sourcemaps/index.ts`) & tests in `apps/collector/src/sourcemaps/sourcemaps.test.ts`:
  - `r2MapKey(buildId: string, scriptPathname: string): string | null` — produces `sourcemaps/<cleanBuildId>/<cleanScriptPath>.map`, rejecting traversal, control characters, empty/invalid buildIds, and non-JS paths.
  - `createR2MapStore(bucket: R2Bucket, buildId: string, opts?: AssetsStoreOptions): SourceMapStore` — lazy per-isolate bounded-LRU store enforcing `maxMapBytes` (`16 MiB` default, checking `obj.size` before buffering `arrayBuffer()`) and caching negative misses cleanly.
  - `createCompositeMapStore(opts: { r2?: R2Bucket | null; buildId?: string | null; assets: Pick<Fetcher, 'fetch'>; origin: string; storeOpts?: AssetsStoreOptions }): SourceMapStore` — tries `SOURCEMAPS_R2` first when bound + `buildId` valid, transparently falling back to `createAssetsMapStore(assets, origin)` when unbound or on R2 miss/error so production never regresses before bucket cutover.

## Steps

1. Read `apps/collector/src/sourcemaps/store.ts`, `apps/collector/src/sourcemaps/sourcemaps.test.ts`, and `apps/collector/src/env.ts` to match existing security invariants (3-pass decode traversal checks, `maxMapBytes` streaming/size cap, bounded LRU eviction).
2. Write unit tests first in `apps/collector/scripts/sync-r2-assets.test.ts` and `apps/collector/src/sourcemaps/sourcemaps.test.ts` covering:
   - `r2MapKey`: valid `buildId` + `/assets/main-abc12345.js` -> `sourcemaps/<buildId>/assets/main-abc12345.js.map`; rejects `..`, `%2e%2e`, control chars, slashes in `buildId`, and non-JS extensions.
   - `createR2MapStore`: lazy fetch on miss, LRU hit without duplicate `bucket.get()`, oversized `obj.size > maxMapBytes` rejected without calling `arrayBuffer()`, and R2 throw isolated to `null`.
   - `createCompositeMapStore`: uses R2 when present, falls back to `env.ASSETS` when R2 is unset or returns `null`.
   - `planR2Sync`: deterministic SHA-256 keying, correct `Content-Type`/`Cache-Control` headers for `.ktx2`, `.png`, `.glb`, `.json`, incremental skip of unchanged hashes, and `--dry-run` makes zero upload calls.
3. Implement `apps/collector/src/sourcemaps/r2-store.ts` and export from `apps/collector/src/sourcemaps/index.ts`.
4. Implement `apps/collector/scripts/sync-r2-assets.mjs` with `--dry-run` default and injectable uploader for tests.
5. Write `docs/design/67-r2-media-and-sourcemaps.md` clearly separating what is built now vs. the Cloudflare R2 bucket creation / custom-domain steps awaiting Paul's confirmation.
6. Run `pnpm --filter @arcward/collector test`, `node apps/collector/scripts/sync-r2-assets.mjs --dry-run`, and `pnpm check --strict`.

## Definition of done

- `docs/design/67-r2-media-and-sourcemaps.md` documents the R2 media + private sourcemap architecture, headers, 30-day lifecycle, and Paul's manual Cloudflare cutover checklist.
- `sync-r2-assets.mjs --dry-run` runs cleanly against the repo's `assets/surfaces/` and `assets/models/` and produces deterministic upload plans without modifying Cloudflare state.
- `createR2MapStore` and `createCompositeMapStore` are exported from `apps/collector/src/sourcemaps/index.ts`, enforce `maxMapBytes` + traversal guards + bounded LRU, and fall back cleanly when `SOURCEMAPS_R2` is absent.
- `pnpm --filter @arcward/collector test` and `pnpm check --strict` pass; dry-run inventory summary logged in `docs/log/YYYY-MM-DD-infra-r2-media-and-sourcemaps-offload.md`.

## Out of scope

- Provisioning R2 buckets, configuring `assets.arcward.app` DNS/custom domain, or adding live `r2_buckets` bindings to `wrangler.jsonc` (requires Paul's explicit Cloudflare confirmation).
- Switching `apps/web` runtime asset URLs to `https://assets.arcward.app` (follow-up cutover PR once the bucket and domain are live).
- Meshopt `.glb` compression (`infra-models-meshopt-compression`).
