# 2026-12-12 content-leaf-habit (#5205)

Claude Code (Opus 5.5), thread "Show the seasons on the land".

## What I did

- `PlantSpeciesBase` gains optional `leafHabit?: 'evergreen' | 'deciduous'` (type
  `PlantLeafHabit`) and `autumnColour?: Rgb` (linear). Schema `plant-species.json` accepts
  and validates both (enum; rgb 0..1, three items).
- `packages/content/src/life/leaf-habit.ts`: `leafHabitOf` (absent = evergreen, SL3),
  `autumnColourOf` (absent = `DEFAULT_AUTUMN_COLOUR`, warm amber `[0.78, 0.36, 0.06]`, SL5).
- Exported from both package entries (`src/index.ts` and `src/workerd.ts`, which a test keeps
  in step). These two files are outside the task's `owns`; the change is three export names
  and one type name, and the helpers cannot be reached by `@arcward/render` without it
  (the package has only the `.` export).
- Every shipped species now has an explicit habit, and every deciduous one its own colour.
- Tests first: `life/leaf-habit.test.ts` (accepts both habits, rejects an unknown habit and a
  bad colour, defaults, every shipped species explicit, both habits present among trees and
  among ground cover).

## Species table

For ground cover, "deciduous" means it dies back to straw in the cold season.

| Species | Kind | Habit | Autumn colour (linear) | Why |
| --- | --- | --- | --- | --- |
| crimson-dome | tree | deciduous | 0.32, 0.04, 0.05 (wine brown) | Broadleaf (card) round crown, temperate redwold and bloom-downs |
| ember-parasol | tree | evergreen | (none) | Dry-adapted (water affinity -0.2) umbrella crown, savanna-like |
| frost-larch | tree | deciduous | 0.86, 0.60, 0.12 (larch gold) | Needles, but a larch: drops them in winter, as real larches do |
| glacier-cone | tree | evergreen | (none) | Conifer (needle, cone) |
| meadow-bloom | ground cover | deciduous | 0.62, 0.50, 0.20 (straw) | Meadow flowers die back |
| mirror-willow | tree | deciduous | 0.85, 0.72, 0.25 (pale yellow) | Willow by water, temperate |
| orchid-spire | tree | deciduous | 0.55, 0.20, 0.06 (bronze) | Broadleaf (card) column crown, temperate bloom-downs |
| rime-heather | ground cover | evergreen | (none) | Heather, cold and high |
| salt-sedge | ground cover | evergreen | (none) | Sedge on salt shores |
| scarlet-fern | ground cover | deciduous | 0.40, 0.12, 0.03 (russet) | Bracken-like fern dies back russet |
| sunburst-crown | tree | deciduous | 0.90, 0.42, 0.03 (golden orange) | Broadleaf (card) round crown, temperate |
| turquoise-frond | tree | evergreen | (none) | Tropical fronds by water |

## Result

No visible effect on its own: nothing reads the fields until `render-trees-seasons` (#5208)
and `render-groundcover-seasons` (#5209). No render golden image changes.
