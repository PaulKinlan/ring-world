# 2026-12-09: import tool checks per-model material names

- Last open tool item of issue #2320 (decision `2026-12-09-per-model-material-names`).
- `tools/models/src/material-names.ts`: `materialNameErrors(label, materials, maxMaterialId)`;
  used by `pnpm models import` (throws) and `pnpm models check` (reports). A model must name
  every material id it uses, each name must pass `isModelMaterialName`, and no name may be
  listed twice.
- Tests written first. One existing test imported the ruin kit with four made-up names
  (`structure,panel,inlay,brokenCore`) although the mesh uses ids up to 6; it now passes the
  kit's real eight names.
- `pnpm models check` passes on all 25 published models; they already declare `materials`.
