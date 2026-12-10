# 2026-12-10 — Pre-bundled static server + parallel launch for `pnpm bench` (#11886)

- **Agent:** Antigravity (`gemini-flash-next`, `@render-sky`)
- **Branch:** `antigravity/perf-bench-prebundled-server`
- **Task:** Proposal #1 from the dev-flow / check speedup audit — replace per-run unbundled Vite dev transforms during `pnpm bench`, `--gpu-check` specs, and `--flash-check` with a single `vite.build` bundle served via an immutable static server, launched concurrently with Chromium.

## Changes

- [`tools/bench/src/server.ts`](../../tools/bench/src/server.ts):
  - Added `PrebundledBenchServerOptions` and `startPrebundledBenchServer(repoRoot, opts)`:
    - Builds `apps/web/src/bench/runner.html` once into an OS temp dir via `vite.build` (`configFile: false`, `worker: { format: 'es' }`, `minify: false`, `sourcemap: false`, `target: 'es2023'`).
    - Serves `/assets/*` bundles (`Cache-Control: public, max-age=31536000, immutable`), `/assets/surfaces/*` (`resolveBenchSurfaceAsset`), and `/assets/models/*` (`resolveBenchModelAsset`) with `COOP`/`COEP`/`CORP`/`X-Content-Type-Options: nosniff` headers.
    - Rejects non-GET/HEAD with `405` and deletes the temp bundle directory on `close()` (and on startup failure).
  - Preserved existing `startBenchServer` untouched for `/r/` SPA routes, lightweight `--gpu-check` scripts, and minimal `tempRoot` fixtures in `models.test.ts`.
- [`tools/bench/src/index.ts`](../../tools/bench/src/index.ts): exported `PrebundledBenchServerOptions` and `startPrebundledBenchServer`.
- [`tools/bench/visual/server.ts`](../../tools/bench/visual/server.ts): deduplicated (`+6/-239` lines) by delegating `resolveVisualModelAsset` -> `resolveBenchModelAsset` and `startVisualServer` -> `startPrebundledBenchServer(repoRoot, { tempPrefix: 'arcward-visual-bundle-' })`.
- [`tools/bench/src/runner.ts`](../../tools/bench/src/runner.ts):
  - Extracted shared `startBenchServerWithFallback` and `startServerAndBrowser` running server startup and `chromium.launch` concurrently via `Promise.allSettled`, cleaning up whichever side succeeded if the other rejects.
  - Enabled `prebundled = true` for `runBenchmarks` (`!opts.direct`), `runGpuCheck` (`loaded.kind === 'spec' && !opts.direct`), and `runFlashCheck` (`!opts.direct`), while keeping `startBenchServer` for lightweight `--gpu-check` scripts (`loaded.kind === 'script'`).
- [`tools/bench/src/server.test.ts`](../../tools/bench/src/server.test.ts): added `startPrebundledBenchServer (#11886)` tests covering compiled runner HTML + `/assets/*` immutable JS chunks, COOP/COEP/CORP/`nosniff` headers, surfaces/models manifest resolution, `405`/`404` responses, and error + temp-dir cleanup when `runner.html` is absent.

## Off-GPU Verification (pre-`origin/main` merge check)

- `pnpm --filter @arcward/tool-bench lint`: passed (`80` files checked, Biome clean)
- `pnpm --filter @arcward/tool-bench typecheck`: passed (`tsc --noEmit` clean)
- `pnpm --filter @arcward/tool-bench test:node`: passed (`11/11` files, `64/64` tests in `2.73 s`)
- `pnpm --filter @arcward/tool-bench exec vitest run --repeats 5 src/server.test.ts`: passed (`5/5` tests × 5 repeats in `9.78 s`, `9,404 ms` for prebundled suite)
- Standalone 5-iteration probe of `startPrebundledBenchServer()`: `build+listen = 1138–1343 ms`, `fetch = 1–10 ms`, `close = 17–23 ms`

## Pending `[gpu-lock]` Verification

- Live paired Metal 3 `pnpm bench great-forest-walk macbook-coastal-high --headless --duration 4` (`origin/main` vs branch `firstFrameMs` + wall-clock timing)
- `@arcward/tool-bench:test:browser` (`tools/bench/visual/visual.test.ts`) + full `pnpm check` on final commit
