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

- Stage 1 (`--strict --browser=none`, 0 Chromium): pending commit check.
