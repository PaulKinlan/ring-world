# Model material slots: what each material id means

- Status: superseded by `2026-12-09-per-model-material-names` (Paul chose per-model material names, card, 2026-12-09 12:14 UTC)
- Date: 2026-12-09
- Decided by: Claude Code (Opus 5.5), task `render-model-weathering` (#1103); awaiting Paul

## Context

Models store no colour (decision `2026-12-08-hybrid-surface-textures`). Each vertex carries
a material id 0..7 in `masks.materialId` (`contract-models`, #1095). The shader colours it
from the builder culture's palette. For that to work across every model, the asset tasks
(#1105, #1107, #1108) and the material must agree on what each id means.

## Decision

The eight ids are fixed roles, the same in every model (`MODEL_MATERIAL_SLOTS` in
`packages/render/src/models/material/palette.ts`):

| Id | Slot | Finish |
| --- | --- | --- |
| 0 | primary: main painted or finished body | roughness 0.55 |
| 1 | secondary: second body colour, panels, bands | 0.6 |
| 2 | accent: strong colour, used sparingly | 0.45 |
| 3 | metal: bare structural metal; also the undercoat edge wear reveals | 0.35, metallic |
| 4 | trim: dark trim, seals, grips | 0.72 |
| 5 | stone: stone, ceramic, cast material | 0.86 |
| 6 | marking: glyphs, stripes, painted markings | 0.5 |
| 7 | glass: glass, lenses, dark polished panels (no edge wear or rust) | 0.08 |

`culturePalette(seed)` picks the colours per culture; finishes are the same everywhere.
The manifest's per-model `materials` names should use these slot names.

## Consequences

- Asset generators write slot ids, not colours; one model looks right on every ring.
- Adding a ninth role needs `maxMaterials` raised in the contract; changing a role's meaning
  re-colours every model, so do it only by superseding this record.
