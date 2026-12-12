---
id: worldgen-season-look
title: "Season look at a place and time, from the season cycle and climate"
milestone: ideas
wave: 28
package: packages/worldgen
owns:
  - packages/worldgen/src/ecology/season-look.ts
  - packages/worldgen/src/ecology/season-look.test.ts
depends_on: [contract-season-look]
critical_path: false
size: S
design: [62-the-land-through-the-year.md, 23-weather-atmosphere-water.md, 12-living-world.md]
---

## Goal

A pure, deterministic function that says how the land looks at a place and time: leaf, autumn
colour, snow, dryness, bloom, season phase and snow line shift (design 62, "Where the numbers
come from"). The same function feeds the normal game and G9's year dial.

## Consumes

`deriveSeasonCycle`, `evalSeasonForcing`, `SeasonForcing` (`packages/worldgen/src/ecology/season.ts`);
`climateInto` (23); `SeasonLook`, `sanitizeSeasonLook` from `contract-season-look`; detmath.

## Produces

- `interface SeasonPlace { tempC: number; wetness: number; groundM: number }`.
- `seasonPlaceInto(ctx, sNorm, uNorm, groundM, out: SeasonPlace): SeasonPlace` (from climate).
- `seasonLookInto(cycle, timeS, place, out: SeasonLook): SeasonLook`: allocation-free, uses
  only the time given (choice SL1: no history).

## Steps

1. Tests first: golden values for one ring per class at eight phases of the year (commit them
   under the package's golden folder); a temperate place goes green, amber, bare and snowy in
   order; a hot dry place never has snow and is dry in summer; a ring with weak seasons stays
   within 0.05 of neutral; the result is identical in two runs and wraps at the year's end;
   no allocation in the hot path.
2. `seasonPlaceInto`, then `seasonLookInto`, following the rules in design 62. Record the
   thresholds you chose in the log and in a short "As built" note in design 62.

## Definition of done

Tests pass; the function runs in under 2 µs (bench with `measureBudget`); `pnpm check` passes;
log in `docs/log/`. Pure library with no visible effect on its own: say so in the log.

## Out of scope

Calling it from the game (`web-season-look`); anything drawn.
