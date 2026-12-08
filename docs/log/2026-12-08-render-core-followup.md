# 2026-12-08 render-core follow-up (issue #24)

Tool: Claude Code, model Claude Opus 5.5. After PRs #95 and #104 merged.

- Metric names now come from core's `metric-names.ts` (PR #106): `frameMetric('render')`,
  `renderPhaseMetric(...)`, `gpuPassMetric(...)`. The `gpu.frame` whole-frame GPU
  histogram is gone, because core reserves `.frame` names for whole-thread CPU time; the
  HUD adds the passes. A pass named `frame` or `tick` is reported once as an error and not timed
  (renaming it could collide with another pass's histogram).
- `packages/render/vitest.config.ts` is plain `browserTest()` again: testkit now launches
  Chromium with `--use-angle=vulkan` (#104).
- Decision by Paul (card, 2026-12-08): CI keeps drawing into a texture; canvas tests skip
  where presenting fails (GitHub's runners). The real-GPU check stays open under
  `needs-gpu-check` until Paul runs `node tools/bench/gpu-checks/render-core.ts --heap`.
- Checked: render tests 21 of 21 locally (Chromium 1243, SwiftShader), typecheck, lint.
