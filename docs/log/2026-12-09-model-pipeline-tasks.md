# 2026-12-09 D5 decided and the 3D model pipeline tasks (planning thread)

- Paul asked for more work from the queue (04:32 UTC). No open issue was free, so the
  next decision that unlocks work went to him as a card: D5, the engine for 3D models.
- 04:47 UTC, Paul: "I have a hard requirement of raw WebGPU". Recorded as decision
  `2026-12-09-own-renderer-for-models`; D5 in design 06 marked decided.
- Five M2 task files written from issue #186, cut to a first slice: `contract-models`,
  `tools-model-import`, `render-models`, `render-model-weathering`, `assets-craft-models`.
  Left out of the first slice: compressed textures, R2 hosting, skinned creatures, scans.
- Issue #878 (ringspec inside the Worker runtime): chose to defer, with conditional
  exports as the route when a Worker needs it.
