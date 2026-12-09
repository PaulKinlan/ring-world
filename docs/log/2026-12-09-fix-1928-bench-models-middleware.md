# 2026-12-09 — `fix-1928-bench-models-middleware` (`Closes #1928`)

- **Tool / Model:** Antigravity `gemini-flash-next` (`[antigravity gemini-flash-next]`)
- **Branch / Issue:** `antigravity/fix-1928-bench-models-middleware` (`Closes #1928`)

## Summary

Fixed `startBenchServer` in `tools/bench/src/server.ts` so `?flags=models` benchmark runs (`pnpm bench`, `--visual`, `--gpu-check`) serve `/assets/models/manifest.json` and `*.glb` models with matching COOP/COEP/CORP isolation headers instead of falling back to Vite's `/index.html` SPA HTML (`text/html`). Extracted shared allowlist asset middleware into `tools/bench/src/static-asset.ts` used by both `/assets/surfaces/` (`surfaces.ts`) and `/assets/models/` (`models.ts`), obeying layer-8 `@arcward/tool-bench` package-boundary import rules (`tools/check/src/imports.ts`).

## Changes

1. **`tools/bench/src/static-asset.ts`:** Extracted `resolveAllowlistedAsset` and `createBenchStaticPlugin` handling URI decoding, backslash/NUL/dot-segment traversal rejection, allowlist classification, `GET`/`HEAD` (`405` otherwise), `statSync` regular-file verification (`404` JSON instead of SPA fallback), streaming cleanup on close/error, and `Cross-Origin-{Opener,Embedder,Resource}-Policy` headers.
2. **`tools/bench/src/models.ts`:** Added `BENCH_MODELS_URL_PREFIX`, `BENCH_MODELS_MANIFEST_CACHE`, `BENCH_MODELS_GLB_CACHE`, `ResolvedBenchModelAsset`, `resolveBenchModelAsset`, and `benchModelsPlugin` matching `apps/web/dev/models.ts` (`manifest.json` + lowercase hashed/unhashed `.glb`, rejecting `README.md`, `SOURCE.md`, and traversal).
3. **`tools/bench/src/surfaces.ts`:** Delegated `resolveBenchSurfaceAsset` and `benchSurfacesPlugin` cleanly to `static-asset.ts` preserving all existing exports unchanged.
4. **`tools/bench/src/server.ts`:** Mounted `benchModelsPlugin(repoRoot)` alongside `isolationAndSpaPlugin()` and `benchSurfacesPlugin(repoRoot)` in `startBenchServer`.
5. **`tools/bench/src/models.test.ts`:** Added unit + live `startBenchServer` tests verifying `/assets/models/manifest.json`, `.glb` `GET`/`HEAD` glTF binary serving, JSON `404`/`405` rejection on docs/missing/wire-traversal/non-GET methods, SPA `/r/...` preservation, directory rejection, and clean `close()` teardown (`0` raw `performance.now()`).

## Files Changed

- `tools/bench/src/static-asset.ts`
- `tools/bench/src/models.ts`
- `tools/bench/src/surfaces.ts`
- `tools/bench/src/server.ts`
- `tools/bench/src/models.test.ts`
- `docs/log/2026-12-09-fix-1928-bench-models-middleware.md`

## Checks

- `npx biome check tools/bench/` -> `Checked 74 files in 41ms. No fixes applied.`
- `pnpm --filter @arcward/tool-bench exec tsc --noEmit` -> PASS
- `pnpm --filter @arcward/tool-bench exec vitest run` -> **`10 passed (10), 57 passed (57)` in `20.25s`** (`src/models.test.ts` `4/4`, `src/server.test.ts` `3/3`, `visual/visual.test.ts` `11/11`)
- `node tools/check/src/cli.ts` -> PASS
- `pnpm turbo typecheck lint --affected` -> `2 successful, 2 total` (`581ms`)
