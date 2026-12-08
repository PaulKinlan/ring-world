# 2026-12-08 — Fix #569: Serve `assets/surfaces/` at `/assets/surfaces/` in dev and production

- **Tool / Model:** Antigravity (`gemini-4-neon`)
- **Issue:** `#569` (`web: serve committed assets/surfaces/ library at /assets/surfaces/ for ?flags=surfaces`)
- **Branch:** `antigravity/fix-569-serve-assets-surfaces`

## Context

`assets/surfaces/` (105 runtime files: `manifest.json` 45 KB, `1k/` 17 MB, `2k/` 67 MB, largest individual file `4.44 MB` — well under Cloudflare Workers Static Assets limits of 20,000 files and 25 MiB per file) is committed at the repository root, and `packages/render/src/terrain/materials/library.ts` fetches `/assets/surfaces/manifest.json` and tier textures by default. Previously neither `apps/web/vite.config.ts` nor `apps/collector/src/router.ts` mounted or copied `assets/surfaces/`, returning 404 (or SPA `index.html` fallback) when loading `?flags=surfaces`.

## Changes Made

- **`apps/web/dev/surfaces.ts`:**
  - Added the `surfaces(repo)` Vite plugin (mirroring `apps/web/dev/workbenches.ts`) with strict allowlist resolution (`resolveSurfaceAsset`: `manifest.json`, `(1k|2k)/(bc|fallback)/*.{ktx2,png}`, rejecting traversal, docs like `README.md`, and unknown paths).
  - In dev (`configureServer`), streams `/assets/surfaces/*` directly from `<repo>/assets/surfaces/` with exact `Content-Type` (`application/json; charset=utf-8`, `image/ktx2`, `image/png`), `Content-Length`, `Cache-Control` (`public, max-age=300` for `manifest.json`, `public, max-age=31536000, immutable` for KTX2/PNG textures), `GET`/`HEAD` (`405` otherwise), clean `404` JSON on missing/disallowed paths, and COOP/COEP/CORP isolation headers.
  - In build (`closeBundle`), runs `copySurfaceAssets` to copy only runtime files (`manifest.json`, `1k/`, `2k/`, excluding `README.md`) into `<outDir>/assets/surfaces/` for Cloudflare Workers Static Assets deployment via `apps/collector/scripts/build-for-deploy.mjs`.
- **`apps/web/vite.config.ts`:**
  - Registered `surfaces(repo)` for both `command === 'serve'` (ahead of `@cloudflare/vite-plugin`) and `command === 'build'`.
- **`apps/collector/src/router.ts`:**
  - Added `handleSurfaceAsset` for `/assets/surfaces/*`: enforces `GET`/`HEAD` (`405` otherwise), preserves `304 Not Modified`, converts SPA `text/html` fallback (and error statuses) into JSON `404` so missing textures never return `index.html`, and sets explicit `Content-Type` (`image/ktx2`, `image/png`, `application/json; charset=utf-8`) and `Cache-Control` (`immutable` on `.ktx2`/`.png`, `max-age=300` on `.json`) before `worker.ts` attaches COOP/COEP/CORP/Reporting headers.
- **Tests (`apps/web/dev/surfaces.test.ts`, `apps/web/dev/serve.test.ts`, `apps/collector/src/test/worker.ts`, `apps/collector/src/worker.test.ts`):**
  - Unit tests for path allowlisting, traversal rejection, `README.md` exclusion, and `copySurfaceAssets`.
  - Real Vite + Cloudflare dev server e2e test verifying `manifest.json`, KTX2 (`«KTX 20»`), PNG, `HEAD`, isolation headers, and `404` on `README.md` / missing files.
  - Real Wrangler Workers runtime e2e test verifying `manifest.json`, `.ktx2` MIME + `immutable` + security headers, `404` JSON on missing asset (no SPA HTML fallback), and `405` on `POST`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/web` & `@arcward/collector` `typecheck` & `lint`: 0 errors, 0 warnings (`96 + 43` files)
- `apps/web/dev/surfaces.test.ts`: 4/4 PASS (`11 ms`)
- `apps/web/dev/serve.test.ts`: 4/4 PASS (`1.21 s`)
- `@arcward/collector` `test`: 10/10 files, 100/100 tests PASS (`4.17 s`)
- `pnpm --filter @arcward/web run build`: built in `404 ms`, emitted `105` runtime files under `apps/web/dist/assets/surfaces/` (`manifest.json`, `1k/`, `2k/`, excluding `README.md`)
- `@arcward/web` full test suite: PASS
