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

## Re-cut into smaller tasks (04:55 UTC)

Paul asked to "shard more tasks" (04:48 UTC). Reading taken: cut the model pipeline into
smaller, independent tasks so more agents can work at the same time. The three coarse tasks
(`tools-model-import`, `render-models`, `assets-craft-models`) are replaced. Fourteen tasks
now:

- Wave 13: `contract-models` (planning thread writes it, so nothing waits).
- Wave 14, nine startable at once behind the contract: `tools-model-glb`,
  `tools-model-lod`, `render-model-reader`, `render-model-pass`, `render-model-weathering`,
  `assets-model-flycycle`, `assets-model-personal-ship`, `assets-model-ruin-kit`,
  `worldgen-model-sites`.
- Wave 15: `tools-model-import-cli`, `render-model-workbench`.
- Wave 16: `assets-models-publish`. Wave 17: `models-integration` (`?flags=models`).

Each wave-14 task owns its own directory and reads only the core contract, so none of them
touch the same files.
