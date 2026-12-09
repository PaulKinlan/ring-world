# 2026-12-09: per-model material names

- Paul answered the weathering thread's card at 12:14 UTC: "Per-model material names".
- Decision `2026-12-09-per-model-material-names`; `2026-12-09-model-material-slots` is
  superseded.
- Core (additive): `MODEL_BASE_MATERIALS`, `ModelMaterialName`, `isModelMaterialName`;
  `ModelEntry.materials` documented as the model's own names by local id. Tests first.
- Planning thread's mistake, recorded: it called the fixed slots "engineering detail, not
  a choice for Paul" on #114 at 05:30 UTC while the card was open. A card that is open is
  Paul's to answer.
- Follow-up work: renderer material table keyed by name and per-model lookup (weathering
  and model pass), import tool name check, existing models declare their names. Tracked
  in the issue linked from the pull request.
