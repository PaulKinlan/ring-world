# 2026-12-09 — `sim-building` (Wave M4-C, Issue `#1370`)

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Issue:** Closes `#1370` (`task`, `size-M`, Wave M4-C)
- **Branch:** `antigravity/feat-sim-building`

## Design Notes

- Follows `docs/design/10-digging-and-building.md` & `27-survival.md`, paired cleanly with `@render-post`'s `render-building` (`#1366`):
  - 5 modular structural parts (`timber-beam`, `stone-wall`, `roof-slate`, `alloy-strut`, `shelter-beacon`), 2.0 m × 1.5 m snap grid, slope/reach/support/overlap validation, and `ts0 = 0` wrap safety.
  - Zero-allocation SoA `BuildingPartInstanceBuffer` matching `FaunaCreatureBuffer` conventions (`ts0/u` `Float64Array`, `s/h/yawRad/scaleXYZ/patina` `Float32Array`, `partKindId/enclosed` `Uint8Array`, `seed` `Uint32Array`).
  - Enclosed-shelter evaluation (`detectEnclosedShelter`) detecting >= 3 perimeter wall/beam supports + overhead roof coverage around a sheltered space or `shelter-beacon`.

## Measurements & Checks

- Pending TDD implementation & `@arcward/perfkit` `measureBudget` (`<= 0.20 ms/tick`).
