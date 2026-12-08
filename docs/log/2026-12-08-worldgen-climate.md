# 2026-12-08 worldgen-climate (#339)

Tool: Claude Code (Claude Opus 5.5), Paul's Ring World project thread "Generate rainfall for the water network".

## Goal

A shared climate field in `packages/worldgen` (rainfall and temperature, design 03 step 3)
that the water network (#321, PR 336), plants and weather all read, replacing the water
network's stand-in rainfall in `src/water/network/province.ts`.

## Log

- 12:19 UTC claimed #339, draft PR opened with this log.
- Built `packages/worldgen/src/climate/` (`climate.ts`, tests, golden cases) and exported
  `climateAt`, `climateInto`, `createClimateSample`, `ringClimate` and the constants.
- Design: new "Climate" section in `docs/design/23-weather-atmosphere-water.md`.
  Proposed decision `docs/decisions/2026-12-08-climate-model.md` (seeded wind along the
  ring; builders' habitable mean temperature).
- Golden: `golden/1-dev/climate.json` (rain grid and 32 samples per preset); added to the
  package's `golden:update` script. Chromium golden test added (CI runs it; this
  container cannot run browser tests).

## Measurements (Node 22, this cloud container, `vitest run --project node src/climate`)

| Preset | Ocean | Grid | Grid build | Rain p5 / p50 / p95 mm | Temp p50 °C | Wetness p50 |
| --- | --- | --- | --- | --- | --- | --- |
| bishop | 0.40 | 256 x 25 | 4.8 ms | 122 / 443 / 1,237 | 13.4 | 0.3 |
| great | 0.74 | 1024 x 25 | 16.8 ms | 361 / 724 / 1,066 | 20.9 | 0.4 |
| orbital | 0.30 | 1024 x 25 | 17.3 ms | 51 / 166 / 504 | 13.0 | 0.2 |
| small | 0.54 | 788 x 25 | 13.7 ms | 188 / 502 / 1,296 | 14.4 | 0.3 |
| tuned | 0.23 | 256 x 25 | 4.3 ms | 36 / 149 / 515 | 7.8 | 0.2 |

(After the review fixes below.)

Samples: 4,000 points per preset at |u| < 0.8. Grid build times include first-call JIT.
`climateInto`: about 0.7 µs a sample (100,000 samples). Budget I set: grid 20 ms per ring
per worker (one-off, lazy), sample 1 µs; tests fail only at 10x.

A 2048-cell cap took about 40 ms, so the grid is capped at 1,024 cells around: still at
least the builder layout's resolution on every preset except great and orbital, whose
province noise supplies the finer variety.

## Review fixes (Copilot, PR 347)

- One warm-up lap did not settle moisture on short rings (a flat all-land bishop row
  kept 0.07 to 0.11 instead of the 0.06 floor). `marchRow` now laps until the moisture
  entering the row is unchanged (cyclic fixed point, at most 400 laps). Test added.
- Cells far longer than the rainout length recorded their inlet moisture, carrying a
  wet band hundreds of thousands of km inland on the great preset. A cell now records
  its mean over its length (exponential mean), and on rings with continent-dwarfing
  builder cells the moisture lengths scale to half a builder cell. Test added.

## Swap into the water network (PR 336 merged first)

Agreed with the river thread: whichever merged second swaps. `provinceNode` in
`src/water/network/province.ts` now reads `climateInto(ctx, floorMod(x / provincePeriodS, 1),
clamp(y / 2, -1, 1), scratch, repM).rainMm`; the stand-in seed and octaves are gone. Water
goldens (`src/water/network/golden.json`) and the preview PNGs were regenerated
(`GOLDEN_UPDATE=1`, `WATER_PNG_DIR`). The river thread's log still describes the stand-in;
I left it alone (one log per session).

Checking the river thresholds (DRY_RAIN_MM 350, WET_RAIN_MM 1500) against the land
provinces of each preset showed the great ring's land was almost all desert: its land is
mostly rim spill lands that fill whole rows, which the wind along the ring never reaches.
So I added onshore flow across the ring (design 23) and widened the province noise.
Land provinces after (about 200 per preset, sites spread round the ring):

| Preset | Rain p5 / p50 / p95 mm | Dry (< 350) | Wet (>= 1500) |
| --- | --- | --- | --- |
| bishop | 823 / 1,545 / 3,548 | 0% | 51% |
| great | 139 / 308 / 627 | 60% | 0% |
| orbital | 277 / 593 / 1,154 | 11% | 1% |
| small | 451 / 1,038 / 1,997 | 1% | 22% |
| tuned | 205 / 444 / 862 | 33% | 0% |

The thresholds are kept: they match Earth's semi-arid and very wet lines, and the rings
now differ in character (wide great rings dry, narrow bishop rings wet). The first ring
(small) has almost no dry provinces; if Paul wants dry river beds there, a drier noise
draw or a lower WET line is a one-constant change.

## Left for later

- Swap into the water network (`src/water/network/province.ts`, `rainMm`) once PR 336
  merges, or the water thread swaps it in; its golden hashes then change.
- Seasons and the day-night swing belong to the weather function (23), not here.
