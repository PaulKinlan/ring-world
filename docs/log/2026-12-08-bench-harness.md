# 2026-12-08: bench-harness (Antigravity, Gemini 4 Neon High)

- Implemented task `bench-harness` (#28, `docs/tasks/bench-harness.md`):
  - **M1 scenes (`tools/bench/scenes/*.ts`):** Added all four scenes from plan section 13 (`great-noon-walk`, `great-dusk-climb`, `orbital-sunset-pan`, `small-ring-arch`), discovered automatically by folder scan (`discoverScenes`). Used 45-degree yaw steps in `orbital-sunset-pan` so `sim`'s shortest-angle `lerpAngle` rotates cleanly through the full 360-degree pan.
  - **Browser harness (`apps/web/src/bench/`):**
    - `collect.ts`: `BenchCollector` obs sink aggregating weighted histogram percentiles across 5 s flushes (with span fallback for short runs), counts, GPU adapter info, timestamp-query support, and errors.
    - `harness.ts`: `runBench(app, scene)` and `attachBench(app, search)` driving `?bench=<scene>` strictly through `MainToSim` `followPath` and `MainToRender` `setQuality` messages, waiting for `pathDone`, and exposing `window.__arcwardBench`.
    - `runner.html`, `entry.ts`, `workers/{sim,render}.ts`: standalone Vite benchmark & GPU-check shot entry wiring real `startApp`, `@arcward/sim`, and `@arcward/render` workers so `pnpm bench` runs end-to-end immediately (before `walking-skeleton` replaces `apps/web/src/stubs/*`).
    - `bench.test.ts` (4 Node tests) and `bench.browser.test.ts` (real Chromium isolated + copy-fallback test driving real `@arcward/sim` `followPath`).
  - **CLI runner (`tools/bench/src/`):**
    - `args.ts`, `discover.ts`, `compare.ts`, `server.ts`, `runner.ts`, `cli.ts`, `index.ts`.
    - `pnpm bench [scene...] [--compare <baseline>] [--save <name>] [--duration <s?>] [--fail-on-regression <pct>] [--headed|--headless] [--list] [--json]`.
    - Ephemeral Vite dev server (`server.ts`) serves `apps/web` with COOP/COEP headers and `/r/*` fallback without touching local D1 state.
    - `pnpm bench --gpu-check <task-id>`: reads `## Needs a real GPU` from `docs/tasks/<task-id>.md`, probes WebGPU and refuses software adapters (SwiftShader/llvmpipe/etc.), supports both declarative `export default GpuCheckSpec` modules and standalone executable scripts (`tools/bench/gpu-checks/render-core.ts`) via folder scan, captures full-resolution PNG screenshots + WebM video captures, and writes `docs/log/gpu/<YYYY-MM-DD>-<task-id>.md`.
    - Documented CLI usage, scene contract, `--gpu-check` contract, and terminal/JSON output format in `tools/bench/AGENTS.md`.
  - **Nightly workflow (`.github/workflows/nightly.yml`):** Added `bench` job running all M1 scenes against the cached `main` baseline with `--fail-on-regression 10`, uploading the JSON + markdown report artifact, and opening a GitHub issue on >10% regression or failure.

## Measurements and verification

- `pnpm --filter @arcward/tool-bench typecheck && lint && test`: 4 test files, 11 tests passed (351 ms); Biome clean (19 files).
- `pnpm --filter @arcward/web typecheck && lint && test`: 7 test files / 27 tests passed (isolated) + 2 test files / 7 tests passed (copy fallback); Biome clean (40 files).
- `TURBO_SCM_BASE=origin/main pnpm check`: passed (`repo checks passed: layers, imports, determinism, task files`; 6/6 affected Turbo tasks in 5.71 s).
- End-to-end `pnpm bench --duration 6 --save local-test` (headless Chromium 159.0.8154.6, SwiftShader; GPU timings omitted per decision `2026-12-08-rr4-real-gpu-checks`):
  - `great-dusk-climb`: first-frame `224 ms`, `render.frame` p50 `0.10 ms` / p95 `0.15 ms` (budget `3 ms`), `sim.tickMs` p50 `0.03 ms` / p95 `0.05 ms` (budget `2 ms`).
  - `great-noon-walk`: first-frame `100 ms`, `render.frame` p50 `0.10 ms` / p95 `0.14 ms`, `sim.tickMs` p50 `0.03 ms` / p95 `0.05 ms`.
  - `orbital-sunset-pan`: first-frame `68 ms`, `render.frame` p50 `0.10 ms` / p95 `0.14 ms`, `sim.tickMs` p50 `0.03 ms` / p95 `0.05 ms`.
  - `small-ring-arch`: first-frame `78 ms`, `render.frame` p50 `0.08 ms` / p95 `0.13 ms`, `sim.tickMs` p50 `0.03 ms` / p95 `0.05 ms`.
- Baseline compare `pnpm bench great-noon-walk --duration 6 --compare local-test`: `No regressions > 10% vs local-test (9 metrics compared)`.
- Software adapter refusal `pnpm bench --headless --gpu-check render-core`: refused with exit code 1 (`software GPU adapter detected (google · swiftshader)`).
- Note for `walking-skeleton` / `m1-integration`: calling `attachBench(app)` from `apps/web/src/bench/index.ts` in `apps/web/src/main.ts` (outside `bench-harness` `owns`) will also activate `?bench=<scene>` directly on `/r/...` links in production/preview builds.
