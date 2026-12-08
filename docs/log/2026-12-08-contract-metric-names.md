# Contract: shared metric names

Paul chose "As proposed, names in shared contract" for the HUD metric names (decision
`2026-12-08-hud-metric-names`, in PR 97). `packages/core/src/metric-names.ts` now holds
them: name types and builders (`frameMetric`, `tickMetric`, `gpuPassMetric`,
`renderPhaseMetric`, `tilesMetric`, `memMetric`, `UI_UPDATE_METRIC`), `threadBudgetKey`
and `classifyMetric`, which the HUD uses to sort records.

One rule is stricter than the overlay's first version: a `.frame` or `.tick` name counts
as a thread bar only when its prefix is the thread that recorded it (`render.frame` from
the render thread). Additive, so made mid-wave. Render, sim and the overlay switch to
these after it merges.
