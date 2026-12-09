# D5 decided: raw WebGPU is a hard requirement; models use our own renderer

- Status: accepted
- Date: 2026-12-09
- Decided by: Paul (04:47 UTC: "I have a hard requirement of raw WebGPU")

## Context
D5 in `docs/design/06-open-decisions.md` was the last open design decision: the prototype
was built on raw WebGPU (0012) and the engine was to be chosen after it, leaning towards
Three.js as host for models, animation and UI. Issue #188 argued for staying on our own
renderer; issue #186 proposed a 3D asset pipeline that depends on the answer.

## Decision
Raw WebGPU is a hard requirement. Arcward keeps its own renderer for everything, models
included. No rendering engine (Three.js, Babylon.js or other) is added.

Not chosen: Three.js for models only; deciding later.

## Consequences
- Models are glTF binary (`.glb`) files read by a small loader of our own, limited to the
  subset our import tool writes.
- Animation, skinning and any model-related UI are also ours to build when needed.
- Model tasks (milestone M2), cut small so many agents can work at once:
  `contract-models` first; then in parallel `tools-model-glb`, `tools-model-lod`,
  `render-model-reader`, `render-model-pass`, `render-model-weathering`,
  `assets-model-flycycle`, `assets-model-personal-ship`, `assets-model-ruin-kit`,
  `worldgen-model-sites`; then `tools-model-import-cli`, `render-model-workbench`,
  `assets-models-publish`, `models-integration`.
- Models carry no baked colour, matching `2026-12-08-hybrid-surface-textures`.
- Agents must not add a rendering engine as a dependency, in the app or in workbenches.
