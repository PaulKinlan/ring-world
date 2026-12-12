# 2026-12-12 worldgen-season-look (#5206)

Claude Code (Opus 5.5), thread "Show the seasons on the land".

## What I did

`packages/worldgen/src/ecology/season-look.ts`:

- `SeasonPlace { tempC, wetness, groundM }`, `createSeasonPlace`, `seasonPlaceInto(ctx, s, u,
  groundM, out)` (from `climateInto`; a non-finite `groundM` uses the climate grid's height).
- `seasonPhaseTurns(cycle, timeS)`: the same phase convention as `evalSeasonForcing`
  (0 spring rising, 0.25 summer, 0.5 autumn, 0.75 winter) but unquantised, so the look moves
  smoothly instead of in ecology steps.
- `seasonLookInto(cycle, timeS, place, out)`: pure, detmath only, no allocation, uses only the
  time given (SL1). Returns `out`, sanitised with core's `sanitizeSeasonLook`.
- `SEASON_LOOK_RULES`: every threshold below in one frozen object.
- Exported through `ecology/index.ts` and `ecology/public.ts` (one block each, outside
  `owns`, needed for the package barrel).

## Rules as built (thresholds)

- Temperature today `T = mean + amp·sin(phase)`. Plants answer a lagged wave (0.06 turn);
  snow a slightly lagged one (0.03 turn).
- **Seasonality** `strength = smoothstep(4, 9, amp °C)`; **temperate** gate
  `smoothstep(26, 19, mean °C)` (tropics stay in leaf). Their product scales leaf fall,
  colour and bloom.
- **leaf** `1 - max(bareByWave, bareByCold)`: by wave, lagged sine from -0.3 (start) to -0.8
  (bare), times the gates; by hard cold, lagged temperature 2 °C to -3 °C, anywhere.
- **turn** lagged sine 0.6 to -0.1 times the gates, times a "cooling" factor (lagged cosine
  falling below 0.05 to -0.25), so colour fades over the turn of the year while trees are bare
  and spring leaves return green.
- **snow** `smoothstep(1, -4, T_snow) · smoothstep(0.1, 0.3, wetEff)`.
- **dry** `smoothstep(20, 30, T) · smoothstep(0.55, 0.2, wetEff)`.
- `wetEff = mean wetness · max(0.25, 1 + wetAmp·(0.75 sin - 0.66 cos))` (the ecology's wave).
- **bloom** raised cosine to the 6th power centred at 0.1 turn, times strength, times
  `smoothstep(4, 10, T)`, times `1 - snow`.
- **snow line shift** `amp·sin / 6.5 °C per km` (m).

## What it gives on real rings

Golden values (`golden/1-dev/season-look.json`, one preset per class, eight phases, at
s 0.3, u 0.1, ground 400 m): bishop, orbital and great presets go green with flowers in
spring, dry in summer where it is dry, amber and bare in autumn and winter. The small and
tuned presets have weak seasons (amplitude 4 to 4.6 °C) and stay within 0.05 of neutral.
`amber-hollow` (tuned, orbital light, 8 °C swing) turns and drops its leaves.

No snow lies at 400 m on any preset: their sea-level means are 10 to 19 °C and the swings are
at most 11 °C. Snow shows on high ground (about 6.5 °C colder per km) and through the snow
line shift, which is what design 62 says ("mountains whiten from the top down").

## Measurements

- `seasonLookInto`: 0.094 µs a call normalised (20,000 calls, best of 5, `measureBudget`,
  runner factor 6.0 in a cloud container). Budget 2 µs.

## Result

Pure library, no visible effect on its own until `web-season-look` (#5211) calls it.
