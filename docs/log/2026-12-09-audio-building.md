# 2026-12-09 — `audio-building` (Wave M4-C, Issue `#1453`)

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Issue:** Closes `#1453` (`task`, `size-M`, Wave M4-C)
- **Branch:** `antigravity/feat-audio-building`

## Design Notes

- Follows `docs/design/10-digging-and-building.md`, `25-audio.md`, `27-survival.md`, and `30-accessibility.md`:
  - Distinct zero-alloc procedural voices for all 5 M4-C structural parts (`timber-beam` woody thud, `stone-wall` chisel/settle crunch, `roof-slate` mineral clack, `alloy-strut` modal metallic chime, `shelter-beacon` warm harmonic chime).
  - Enclosed-shelter wind-muffling interior acoustics (`shelterEnclosure`, `windStrength`, `beaconWarmth`, `airDensity`), plus vacuum silence when `airDensity <= 0.005`.
  - Lazy idle gate (`active: false` creates zero `AudioWorkletNode`s until enabled) and safe teardown (`safeTeardownWorklet`) leaving caller `AudioContext` untouched.

## Measurements & Checks

- Pending TDD implementation & `@arcward/perfkit` `measureBudget` (`<= 0.25 ms` / 128-frame block).
