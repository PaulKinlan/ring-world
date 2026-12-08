# Fix #733: Serve `/assets/surfaces/` in `startBenchServer`

- **Agent:** `[antigravity hydrogen-l-tf-xhigh]` (`render-sky` worker)
- **Date:** 2026-12-08
- **Issue:** Closes `#733` (`bug(tool-bench): startBenchServer omits /assets/surfaces/ middleware, breaking ?flags=surfaces in pnpm bench`)
- **Base commit:** `cef28cc` (`origin/main`, after `PR #732` merged)

## Cause

`startBenchServer` in `tools/bench/src/server.ts` creates an ephemeral Vite server with `configFile: false` and only `[isolationAndSpaPlugin()]`. Unlike `apps/web/vite.config.ts`, which mounts `surfaces(repo)` (`apps/web/dev/surfaces.ts`), `startBenchServer` had no `/assets/surfaces/` middleware. Any `?flags=surfaces` run fetched `/assets/surfaces/manifest.json` from Vite's SPA fallback (`200 OK` HTML), throwing `SyntaxError: Unexpected token '<', "<!doctype "... is not valid JSON` inside `assertHealthySceneReport`.

Because `tools/check/src/imports.ts` rejects relative imports that leave a package directory and `tools/bench/package.json` is a layer-8 tool with zero `@arcward/*` dependencies, `tools/bench/src/server.ts` could not import `apps/web/dev/surfaces.ts`.

## Changes

- Added `tools/bench/src/surfaces.ts`: exports `resolveBenchSurfaceAsset` and `benchSurfacesPlugin(repoRoot)`, serving allowlisted `manifest.json` and `(1k|2k)/(bc|fallback)/*.(ktx2|png)` assets from `<repoRoot>/assets/surfaces/` with COOP/COEP/CORP isolation headers, MIME types, `Cache-Control`, `405` on non-`GET`/`HEAD` methods, `404` JSON on unknown/disallowed/traversal paths, and `res.on('close')` stream cleanup.
- Updated `tools/bench/src/server.ts`: wired `benchSurfacesPlugin(repoRoot)` into `startBenchServer` alongside `isolationAndSpaPlugin()` (preserving `PR #732`'s `try/catch` around `server.listen()`).
- Added `tools/bench/src/server.test.ts`: real `startBenchServer(REPO_ROOT)` integration tests covering `manifest.json`, `.ktx2`/`.png` `HEAD` headers, non-GET/HEAD `405`, disallowed paths and raw un-normalized HTTP traversal (`/../` and `/%2e%2e/`) returning `404` JSON instead of SPA HTML, `/r/` SPA HTML fallback, and `resolveBenchSurfaceAsset` backslash/NUL/malformed URL rejection.

## Verification

All checks ran cleanly on top of `origin/main@cef28cc`:

- `pnpm --filter @arcward/tool-bench exec biome check .` — `65` files checked, `0` issues.
- `pnpm --filter @arcward/tool-bench exec tsc --noEmit` — PASS.
- `node tools/check/src/cli.ts` — `repo checks passed: layers, imports, determinism, task files, wgsl`.
- `pnpm --filter @arcward/tool-bench test` — `9/9` files, `48/48` tests PASSED in `10.58 s` (`src/server.test.ts` `3/3` in `125 ms`; `visual/visual.test.ts` `11/11` in `10.163 s` on `apple · metal-3`).
- `pnpm --filter @arcward/web exec vitest run dev/surfaces.test.ts` — `1/1` files, `4/4` tests PASSED (`126 ms`).
- End-to-end silent headless Chromium (`159.0.8154.6`, `apple · metal-3`, `isSoftwareAdapter: false`) `runBenchmarks` on `great-noon-walk` with `flags: ['surfaces']` and `durationS: 2` through `startBenchServer` — completed with `errors: []` (`assertHealthySceneReport` PASS).
