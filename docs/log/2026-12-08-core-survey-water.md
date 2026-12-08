# 2026-12-08: the survey result can name water (for sim-water, #324)

Planning thread (Claude). Asked for by the sim-water thread (PR 372), as its task file says.

- `SurveyResult` in `packages/core/src/messages.ts` gains optional
  `water?: { kind: Exclude<WaterKind, 'none'>; depthM: number }`, set when the survey ray
  lands on water. Dry hits leave it out, so existing senders and readers are unchanged.
- Test in `water.test.ts`, written first (the typecheck failed without the field).
- Follow-up outside core: the survey readout in `packages/ui` should print the water kind
  and depth (issue to be filed by the sim-water thread).
