# Survival mode: Expedition tuned by the ring, wake at camp, cues not meters, play time, no creature danger yet

- Status: accepted
- Date: 2026-12-13
- Decided by: Paul (five decision cards, 22:27 to 22:28 UTC, answering
  `docs/questions/2026-12-13-survival-mode-design.md`)

## Context
Opt-in gentle survival was decided on 2026-12-09. Design 75 sets out how it plays, on rings
whose time is real and whose nights last hours to days. Five choices shaped it.

## Decision
- **SM1, difficulty and tone:** one Expedition setting. Trips need planning; mistakes cost time
  and items, not the save. The ring's condition (pristine to wrecked), class and climate make it
  easier or harder. No player presets in the first version.
- **SM2, death:** you wake at your last camp (or your arrival point). What you carried stays
  where you fell, marked, until you fetch it; only one dropped pack at a time. Worn gear and all
  knowledge are kept.
- **SM3, needs:** water, food, warmth, and air where it is thin, plus health. Shown by cues
  (sound, text, frost) rather than meters, with a "Check yourself" view and a setting for
  always-on meters.
- **SM4, time:** needs run only while you play. A camp is the safe place to stop. Nights are
  never skipped; you play through them with fire and light, or step away.
- **SM5, creatures:** not a danger in the first version. The land, the weather and failing
  machinery are.

S2 (no sleep need), S4 (most transit stations need repair) and S5 (needs per player in shared
worlds; building always costs materials) follow design 27's recommendations.

## Consequences
- The built survival code behind `?flags=survival` is retuned and partly reworked (design 75,
  section 11): play-time pacing, death at camp, cues instead of an always-on HUD, food from the
  ring's tree of life, items and recipes as content files.
- Each ring gets a generated survival profile and per-sector danger rating.
- Presets and creature danger are later, separate work, each needing its own decision.

Paul accepted design 75 as a whole on a card at 23:35 UTC the same day; the ten build tasks are
issues #5958 to #5967.
