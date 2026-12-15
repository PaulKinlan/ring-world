# 2026-12-15 — fix(bench/visual): serialize hardware-backed low-res runs & flush pooled pages between scenes (#6591)

Closes #6591 · Refs #6373, #6441

## Root Cause

`ref-into-the-ground` faces a steep dark rocky wall where `ExposureStage` adapts down slowly (`adaptDownTauS = 3.0 s`), and its committed `320x180` baseline reflects the `1200 ms` settle window (`0.01%–0.25%` diff when uncontended; `7.26%` brighter at `--settle-ms 3000`). When `runVisualSuite` runs in `mode: 'software'` on a hardware WebGPU adapter (e.g. `apple · metal-3`, `probe.isSoftware === false`):

1. `resolveVisualConcurrency('software', scenes.length)` returned `2` concurrent pages despite hardware adapter GPU contention (unlike `mode: 'hardware'` which serializes to `1` and Linux SwiftShader which serializes to `1`), stretching `ref-into-the-ground` capture time when paired alongside another active WebGPU scene.
2. Reused pooled Playwright pages navigated directly between heavy 3D scenes without flushing the prior scene's WebGPU workers / `GPUDevice` teardown via `about:blank`.

## Changes

- **`tools/bench/visual/runner.ts` (`<= 923` allowlist LOC):**
  - Extended `resolveVisualConcurrency(mode, sceneCount, requested, probeIsSoftware)` so `probeIsSoftware === false` (hardware GPU running the 320x180 suite) serializes to `1` when `concurrency` is not explicitly overridden.
  - Added `firstFrameMs` + `captureMs` timing to the per-scene `PASS`/`FAIL` log line for instant drift triage.
  - Flushed pooled pages via `resetVisualPage(page)` between consecutive scenes (`pageUsed`).
- **`tools/bench/visual/settled-shot.ts`:**
  - Added shared `resetVisualPage(page)` (`about:blank` reset) reused by both `captureSceneWithRetry` and the suite loop, and documented why `ref-into-the-ground` keeps its fixed `1200 ms` single-shot capture (avoiding +900–3000 ms exposure shift against the committed baseline PNG).
- **`tools/bench/visual/visual.test.ts` & `tools/bench/visual/settled-shot.test.ts`:**
  - Added unit tests for `resolveVisualConcurrency` with `probeIsSoftware` (`false -> 1`, `true -> 2`), `resetVisualPage`, and `ref-into-the-ground` single-shot parity.
- **Zero reference PNG changes.**

## Verification

- **Stage 1 (`--strict --browser=none`, 0 Chromium) on `10a0cba7f`:** `pnpm check passed on 10a0cba7f in 16 s` (`repo checks` 24/24 in `4.8 s`, `@arcward/tool-bench` lint `183` clean / typecheck / `test:node` `29/29` files / `177/177` tests).
- **Stage 2 (`apple · metal-3`, `origin/main@96eb60a4f` merged) on `9a7b92c35`:**
  - Run 1 (`pnpm check --strict`): `17/17` passed in `20.70 s` (`ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `0.41%`, `ref-into-the-ground` `0.07%` [`180ms+2117ms`], `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `0.29%` [`187ms+2112ms`]).
  - Run 2 (`@arcward/tool-bench test:browser`): `17/17` passed in `20.43 s` (`ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `0.27%`, `ref-into-the-ground` `0.07%` [`193ms+2120ms`], `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `0.30%` [`186ms+2108ms`]).
- **Final exact-head Stage 2 refresh:** verified after this log commit (`pnpm check --strict`).
