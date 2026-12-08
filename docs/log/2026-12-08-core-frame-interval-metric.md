# 2026-12-08: core gets the frame-interval metric name (for #267)

Planning thread (Claude). Asked for by the thread doing #267 (PR 352): nothing measured the
time between frames, so 60 fps could not be checked.

- `FRAME_INTERVAL_METRIC = 'render.interval'` in `packages/core/src/metric-names.ts` (hist,
  ms: time between render-worker frame callbacks).
- `classifyMetric` puts it in the `thread` group against `FRAME_BUDGET_MS.total` (16.6 ms),
  and only when the render thread records it. Without this it would read as a render CPU
  phase against 3 ms.
- `renderPhaseMetric('interval')` now throws: the name is reserved, like `frame` and `tick`.
  No existing code uses that phase name (searched).
- Additive: follows decision `2026-12-08-hud-metric-names`.

Open: the HUD labels thread rows by thread id, so this shows as a second "render" row until
the ui gives it its own label (issue to be filed by the #267 thread).
