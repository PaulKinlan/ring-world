# Perf: Slay #1 Slowest Browser Test (`skeleton.browser.test.ts`) & #1 Slowest Node Test (`dev/serve.test.ts`)

- **Date:** 2026-12-10
- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/perf-web-slowest-tests`

## Root Causes Found

1. **`apps/web/src/skeleton/skeleton.browser.test.ts` (`180.40 s` isolated + `63.19 s` copy = `243.6 s` in full suite; `79.00 s` solo):**
   - Serialized all 13 tests (shared-memory E2E, copy-fallback E2E, 28× `makeNoopWorker` default-flag opt-out boots, `hud: false`, and pure status-line/flag tests) in a single browser test file.
   - All 28 `makeNoopWorker` default-flag boots plus `hud: false` and the 4 E2E boots omitted a place slug (`/r/tessaly-dawn`), triggering **33 redundant `start-view` Web Worker terrain/overlook searches** (`~1 s` each solo, `~62 s` + `31 s` under full-suite load!).
   - `hud: false` spawned full real WebGPU/sim/worldgen workers just to check that `#skeleton-status` and `SKELETON_HINT` stay absent when `view` and `firstFrame` arrive.
2. **`apps/web/dev/serve.test.ts` (`59.72 s` under full-suite load, `39.32 s` solo — #1 slowest Node test in the repo):**
   - `apps/collector/src/router.ts` statically imported `./mcp/handler.ts`, `./routes/shared-directory.ts`, and `./routes/admin.ts`, dragging all of `@arcward/worldgen` and `@arcward/sim` (~600+ modules) into `workerd` during `@cloudflare/vite-plugin`'s `configureServer` (`initRunners` + `getCurrentWorkerNameToExportTypesMap`), spending `35–55 s` before the first HTTP request even ran!
   - `dev/serve.test.ts` also started Vite with default monorepo chokidar file watching, HMR WebSockets, client dep discovery, and sequential HTTP fetches.

## Changes Made

- **Split & optimized walking-skeleton browser tests (`apps/web/src/skeleton/`):**
  - Replaced monolithic `skeleton.browser.test.ts` with 3 balanced parallel files (`skeleton-shared.browser.test.ts`, `skeleton-copy.browser.test.ts`, `skeleton-defaults.browser.test.ts`) plus shared `skeleton-test-helpers.ts`, preserving all 13 tests and every assertion verbatim (and matching `src/skeleton/skeleton*.browser.test.ts` for copy-mode globs).
  - Used deterministic place slug `/r/tessaly-dawn/ba-bil` in `boot()` and `defaults` tests to skip redundant `start-view` worker searches (`start-view` is tested directly in `src/integration/start-view.test.ts`).
  - Switched `hud: false` in `skeleton-defaults.browser.test.ts` to deterministic fake workers emitting `view` + `firstFrame` messages (matching the sibling `firstFrame after stop()` test).
- **Eliminated eager `@arcward/worldgen` + `@arcward/sim` boot drag on collector routes & `dev/serve.test.ts`:**
  - `apps/collector/src/router.ts`: lazily `await import(...)` `./mcp/handler.ts`, `./routes/shared-directory.ts`, and `./routes/admin.ts` only when `/mcp`, `/_/w/directory`, or `/admin*` is requested (importing `MCP_ENDPOINT` directly from lightweight `./mcp/types.ts`). Keeps `wrangler deploy --dry-run` clean and also cuts `pnpm dev` startup and non-MCP collector worker test cold starts.
  - `apps/web/dev/serve.test.ts`: disabled repo-wide chokidar watching, HMR, and client dep discovery (`server: { port: 0, open: false, watch: null, hmr: false }`, `optimizeDeps: { noDiscovery: true }`) and parallelized independent route assertions with `Promise.all`.

## Measured Before vs. After (Same Machine, Zero Assertions Removed)

| Suite / File | Before | After | Speedup |
| --- | ---: | ---: | ---: |
| `apps/web/dev/serve.test.ts` (solo / full-suite load) | `39.32 s` (`59.72 s` full) | **`7.95 s`** (`19.09 s` cold) | **`5.0×` solo / `7.5×` full** |
| `skeleton` `defaults` opt-outs (26× boots) | `19.84 s` (`62.11 s` full) | **`729 ms`** | **`27×–85×`** |
| `skeleton` `defaults` debug-grid | `3.10 s` (`8.47 s` full) | **`99 ms`** | **`31×–85×`** |
| `skeleton` `hud: false` | `1.54 s` (`19.67 s` contention) | **`15 ms`** | **`102×`** |
| `skeleton-*.browser.test.ts` (isolated, 3 files / 13 tests) | `79.00 s` (`180.40 s` full) | **`44.01 s`** | **`1.8×` solo / `4.1×` full** |
| `skeleton-*.browser.test.ts` (copy mode) | `63.19 s` full | **`39.64 s`** | **`1.6×`** |
| `apps/collector` `routes/health.test.ts` live `workerd` | `20.71 s` full | **`1.90 s`** | **`~10×`** |

## Verification

- `biome check apps/web/src/skeleton/ apps/web/dev/serve.test.ts apps/collector/src/router.ts`: `17 files, 0 issues`
- `tsc -p apps/web/tsconfig.json --noEmit`, `apps/web/tsconfig.node.json --noEmit`, `apps/collector/tsconfig.json --noEmit`: `0 errors`
- `wrangler deploy --config apps/collector/wrangler.jsonc --dry-run`: `PASS` (`2311.87 KiB / gzip 542.32 KiB`, `633` assets)
- Full `pnpm check` result recorded on PR upon completion.
