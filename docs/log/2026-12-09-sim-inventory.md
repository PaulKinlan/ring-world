# 2026-12-09 — `sim-inventory` (Wave M5-B, Issue `#1349`)

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Issue:** Closes `#1349` (`task`, `size-M`, Wave M5-B)
- **Branch:** `antigravity/feat-sim-inventory`

## Design Notes

- Follows `docs/design/10-digging-and-building.md`, `docs/design/27-survival.md`, and `docs/plan/2026-12-09-future-milestones.md` Section 5:
  - Strictly opt-in (`?flags=survival`), zero cost / dormant in Explore mode.
  - 16-slot / 36 kg bounded pack with deterministic item catalog (`terrain`, `flora`, `salvage`, `gear`, `ration`), foundation unbreakable exclusion (`0` yield), hand vs shelter recipes, atomic craft execution, S3a drop-bundle export, and OPFS-ready snapshot codec.
  - Standalone inside `packages/sim/src/inventory/**` with zero dependency on unmerged `#1336` (`survival` optional hook cleanly decoupled or tested directly).

## Measurements & Checks

- Pending TDD implementation & `@arcward/perfkit` `measureBudget` (`<= 0.15 ms/tick`).
