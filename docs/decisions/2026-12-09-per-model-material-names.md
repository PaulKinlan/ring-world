# Each model names its own materials

- Status: accepted
- Date: 2026-12-09
- Decided by: Paul (card, 12:14 UTC: "Per-model material names")
- Supersedes: `2026-12-09-model-material-slots`

## Context
Models store no colour; each vertex carries a material id 0..7. The weathering task
proposed that the eight ids mean the same eight things in every model. The planning
thread accepted that on issue #114 as a working convention while Paul's card was still
open, which was a mistake: it was his choice. He chose the other option.

## Decision
A model's material ids are local to that model. Its manifest entry lists the names:
`ModelEntry.materials[i]` is the name of id `i` in that model's `masks`. A lookup in the
renderer maps each name to how it looks (palette role and finish).

- Names are an open set. `MODEL_BASE_MATERIALS` in `@arcward/core` is the starting
  vocabulary (the eight names from the superseded record). A name must pass
  `isModelMaterialName`.
- A new look is a new name plus one row in the renderer's material table. No model or
  contract changes.
- A name the renderer does not know draws as `primary` and is reported once.
- At most 8 materials a model, as before (`MODEL_LIMITS`).

Not chosen: eight fixed ids with one meaning in every model (the weathering task's and
the planning thread's recommendation).

## Consequences
- Runtime files do not change: the vertex layout and `masks.materialId` stay as they
  are, and the manifest already carries `materials`.
- Models already built wrote the fixed ids. They stay valid by declaring
  `materials: ['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'marking',
  'glass']` (or the prefix they use). New models may number and name freely.
- Renderer: the material table is keyed by name, and the model pass gives each model a
  small table from its local ids to finishes and palette roles. One more 8-entry lookup
  a model; no extra draw calls. `BUDGETS.modelsGpuMs` is unchanged and must still hold.
- Tools: the import tool requires a `materials` list as long as the highest id used and
  checks every name with `isModelMaterialName`.
