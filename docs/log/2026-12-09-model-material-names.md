# 2026-12-09 Per-model material names in the model material

Tool: Claude Code (Opus 5.5), project thread "Add weathering to models" (follow-up to #1103).

## Why

Paul chose "Per-model material names" on the material slots card (12:14 UTC): each model
names its own materials, and a lookup maps names to palette colours. The planning thread
writes the decision record (superseding the proposed `2026-12-09-model-material-slots`) and
the core vocabulary; this change is the render side.

## What I did

In `packages/render/src/models/material/`:

- `names.ts`: `resolveModelMaterialName(name)` (exact base name, then an alias such as
  hull→primary, thruster→metal, underside→secondary, canopy→glass (one exported table,
  `MODEL_MATERIAL_ALIASES`), then any word inside the
  name; unknown → primary, reported once per name as obs event `models.unknown-material`),
  `modelMaterialRolesWord(materials)`, `writeModelMaterialRoles(out, models)`.
- The shader reads one u32 per model: nibble i = (role XOR i). A zero word is the identity,
  so the eight base names in order, and any caller that leaves `ModelSurfaceInput.roles`
  unset, render exactly as before (checked on the GPU: zero changed pixels).
- WGSL `modelMaterialRole(localId, roles)`; `modelSurface()` and `modelRoughness()` use it.
- The preview harness takes `materials` to show a remap.

## Checks

Node: 61 tests in `src/models` pass (7 new). Browser (SwiftShader): 12 pass, including the
model pass's own tests and a new identity/remap test. Typecheck and biome pass.

## Left for the pass thread

Bind an `array<u32>` storage buffer (from `writeModelMaterialRoles`) indexed by the
instance's model index and set `s.roles`; use `modelMaterialRole(...)` in
`modelSurfaceMacro` and `modelRoughnessMacro` in `models/model.wgsl.ts`.
