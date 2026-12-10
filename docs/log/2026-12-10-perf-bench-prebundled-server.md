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

## Live Metal 3 `pnpm bench` Comparison (`ABBA`, `apple · metal-3`, `0` errors/warnings)

Command: `pnpm bench great-forest-walk macbook-coastal-high --headless --duration 4` (`A` = `origin/main` `452f6e3ad`, `B` = `antigravity/perf-bench-prebundled-server` `e7a07944e`, order `A1 B1 B2 A2`):

| Metric | `origin/main` (`A1`, `A2` -> mean) | Pre-bundled (`B1`, `B2` -> mean) | Delta |
| --- | --- | --- | --- |
| `great-forest-walk` `firstFrameMs` | `1,834.1 ms`, `1,664.4 ms` -> **`1,749.2 ms`** | `325.1 ms`, `422.6 ms` -> **`373.9 ms`** | **`-1,375.4 ms` (`-78.6%` / `4.68x` faster)** |
| `macbook-coastal-high` `firstFrameMs` | `789.1 ms`, `894.3 ms` -> **`841.7 ms`** | `229.4 ms`, `314.2 ms` -> **`271.8 ms`** | **`-569.9 ms` (`-67.7%` / `3.10x` faster)** |
| Total 2-scene wall-clock | `14.791 s`, `14.346 s` -> **`14.569 s`** | `14.290 s`, `14.311 s` -> **`14.300 s`** | **`-0.269 s`** (one-time `~1.2 s` build overlaps `chromium.launch` and pays back by scene 2) |

## Full Check (`[gpu-lock]`)

Uncached `pnpm install --frozen-lockfile --prefer-offline && pnpm check` on `86b7f8038` (`0` cached across all tasks):

- **`pnpm check passed on 86b7f8038 in 23 s`**
- Repo checks: `19/19` passed in `2.7 s` (`layers`, `imports`, `determinism`, `task files`, `wgsl`, `lockfile`, `decisions`, `models`, `perf-now`, `exports`, `wasm-budget`, `no-innerhtml`, `no-aw-ui-hidden`, `ui-hygiene`, `hud-z-ladder`, `ip-hygiene`, `content-manifest`, `test-hygiene`, `pr-quality-guards`)
- `@arcward/tool-bench:typecheck`, `@arcward/tool-bench:lint` (`80` files, Biome), `@arcward/tool-bench:test:node`: **`11/11` files / `64/64` tests** in `1.99 s` (`server.test.ts` `5/5` in `1.77 s`)
- `@arcward/tool-bench:test:browser` (`visual/visual.test.ts`): **`1/1` file / `15/15` tests** in `14.67 s` (`startVisualServer` `1,527 ms` + `7/7` `apple · metal-3` reference views `0.00%–0.20%` diff in `12,486 ms`)
