# 2026-12-09 — Serve & bundle `/assets/models/` (`#1416`)

- **Tool / model:** `antigravity gemini-4-neon`
- **Issue:** `#1416` (`found`, prerequisite for `#1116` `models-integration` and `#1115` `assets-models-publish`)
- **Branch:** `antigravity/feat-1416-assets-models-serving`

## What changed

1. **`apps/web/dev/models.ts` + `apps/web/dev/models.test.ts`:**
   - Added `resolveModelAsset(modelsRoot, url)`, `copyModelAssets(modelsRoot, outDir)`, and the `models(repo)` Vite plugin mirroring `apps/web/dev/surfaces.ts` (`#569`).
   - Serves `/assets/models/manifest.json` (`application/json; charset=utf-8`, `max-age=300`) and `/assets/models/**/*.glb` (`model/gltf-binary`, `public, max-age=31536000, immutable` for content-hashed `*.<8-hex>.glb` files) with COEP/COOP/CORP headers during `pnpm dev`, `pnpm wb`, and Vitest browser tests, returning 404 JSON for missing files, docs (`README.md`, `SOURCE.md`), traversal, or non-allowlisted paths and 405 for non-GET/HEAD.
   - Copies only `manifest.json` and `*.glb` into `<outDir>/assets/models/` on `vite build` (returning `0` cleanly when `assets/models/` does not exist yet).
2. **`apps/web/vite.config.ts`, `apps/web/vitest.config.ts`, `apps/web/vitest.copy.config.ts`:**
   - Mounted `models(repo)` alongside `surfaces(repo)` in Vite serve/build and Vitest isolated/copy configs.
3. **`apps/collector/src/router.ts`, `apps/collector/src/test/worker.ts`, `apps/collector/src/worker.test.ts`:**
   - Added `/assets/models/` static asset route returning `model/gltf-binary` + immutable caching for content-hashed `.glb` files, `application/json; charset=utf-8` + `max-age=300` for `manifest.json`, 404 JSON for missing/HTML-fallback/non-runtime files (such as `README.md`), and 405 for non-GET/HEAD.

## Checks

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `@arcward/web` `typecheck` (browser + node), `biome check .` (`251` files, `0` issues), `vite build` (`753 ms`): PASS
- `@arcward/web` Node Vitest `dev/{models,surfaces,serve}.test.ts`: **3/3 files, 12/12 tests PASS**
- `@arcward/collector` `typecheck`, `biome check .` (`52` files, `0` issues), `vitest run`: **14/14 files, 145/145 tests PASS** (`5.09 s`)
