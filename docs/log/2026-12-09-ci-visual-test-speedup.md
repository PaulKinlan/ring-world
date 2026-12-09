# Session Log: `perf(ci,bench)` — `tools/bench/visual` static bundle + pooled page capture (#2048)

**Tool / Model:** `[antigravity gemini-flash-next]`
**Issue:** [#2048](https://github.com/PaulKinlan/ring-world/issues/2048) (`Main #876` run `48255440544` job `148135884443`, `@light` Retrospective v3)
**Date:** 2026-12-09

## Cause

In `Main #876`, `@arcward/tool-bench:test` took `277.03 s` (`visual/visual.test.ts`: `275.54 s` total; `reference view software baseline comparison`: `273.21 s`), running the 4 core M1 views sequentially:
1. `runVisualSuite` started an unbundled Vite dev server (`startBenchServer`) with `Cache-Control: no-cache`, causing Chromium to re-fetch and re-parse hundreds of unbundled TS modules across `main`, `render`, `sim`, and `worldgen` workers on every scene (`4x` cold/revalidated loads), and started `startBenchServer` and `chromium.launch` serially.
2. `probeWorkerWebGpu` created and closed a throwaway Playwright page before the loop, then `for (const scene of scenes)` created/closed a new `Page` and captured all scenes sequentially (`concurrency = 1`) even on 4-core CI runners while sleeping `settleMs = 1200` per scene ahead of `createShotSettleTracker`.

## Changes (strictly inside `tools/bench/visual/**`, zero edits to `tools/bench/src/**`, `apps/web/**`, `.github/workflows/**`, `packages/core`, or `pnpm-lock.yaml`)

- **`tools/bench/visual/server.ts`:** Added `startVisualServer(repoRoot)` which runs one `vite` `build()` (`minify: false, sourcemap: false`) on `apps/web/src/bench/runner.html` into a temp directory and serves bundled JS/worker chunks with `Cache-Control: public, max-age=31536000, immutable` + `COOP`/`COEP`/`CORP` isolation headers, `/assets/surfaces/*` (reusing `resolveBenchSurfaceAsset`), and `/assets/models/*` (`resolveVisualModelAsset` allowlist), closing active keep-alive sockets via `httpServer.closeAllConnections()`.
- **`tools/bench/visual/runner.ts` & `index.ts`:**
  - Overlaps `startVisualServerWithFallback(repoRoot)` with `chromium.launch(...)` via `Promise.allSettled` (with symmetric cleanup and clean fallback to `startBenchServer`).
  - Reuses the `probeWorkerWebGpu` page inside a pooled worker group (`resolveVisualConcurrency`: `Math.min(scenes.length, 2)` on `'software'`, `1` on `'hardware'` to avoid GPU contention) while preserving deterministic `scenes` order in `report.json` & `index.html`.
  - Added `resolveVisualSettleMs`: keeps `1200 ms` on hardware GPUs (preserving TAA/foliage M1.5 settle margin) and uses `200 ms` on software WebGPU adapters where `createShotSettleTracker` already enforces `SOFTWARE_UPLOADED_FLOOR = 112` + `queued === 0`.
- **`tools/bench/visual/visual.test.ts`:** Added unit tests for `resolveVisualConcurrency`, `resolveVisualSettleMs`, `resolveVisualModelAsset`, and `startVisualServer` (`0` raw `performance.now()`, `100%` of baseline comparison checks preserved).

## Verification (`origin/main@cc55597e` + changes, Apple Metal 3 `--headless`)

- `pnpm exec biome check tools/bench/visual/`: PASS (`0` fixes/warnings).
- `pnpm --filter @arcward/tool-bench run typecheck`: PASS.
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm turbo typecheck lint --affected`: PASS (`@arcward/tool-bench`, `2/2`).
- `pnpm --filter @arcward/tool-bench test`: **PASS (`9/9` files, `55/55` tests in `12.54 s`; `visual.test.ts` `13/13` in `12.06 s`; all 7 reference views passed in `10.94 s`: `ref-first-light` `0.00%`, `ref-into-the-star` `0.00%`, `ref-long-dusk` `0.00%`, `ref-from-the-ridge` `0.23%`, `ref-under-the-plate` `0.59%`, `ref-into-the-ground` `1.90%`, `ref-high-day` `1.96%`).**
- Software-adapter CI runtime (`2`-page concurrency + single static Vite build + `immutable` cache + `200 ms` pre-tracker settle) will be observed directly on GitHub Actions `packages` check on the PR.
