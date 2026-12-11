# 2026-12-11: worldgen-migration-journeys (#4946, idea G8 Follow the migration)

Claude Code (Fable 5.2), thread "Build follow the migration". Pull request 5095.

## What was built

`packages/worldgen/src/journeys/`: `migrationJourneys(ctx, year, opts?)` and
`herdAt(journey, timeS)`, with `journeyYearAt`, `journeyYearStartS`, `journeyStageAt` and
`journeyEcologyGrid`. Pure, deterministic, plain data. Nothing reads it yet: the sim task (#4947)
and the page task (#4948) follow. Flag name constant: `FOLLOW_MIGRATION_FLAG`
(`follow-migration`); the flag file itself arrives with #4948.

## Season length in real time (the task's first step)

A ring's year is one cycle of seasons: `deriveSeasonCycle(spec).periodGameS`. With ring time
being real time (decision `2026-12-11-ring-time-is-real-time`), game seconds are real seconds.
The code allows 8 to 96 hours with an orbital light, 8 to 48 hours with shadow squares and 6 to
24 hours with artificial light. Measured on five ring names per preset (hours):

| Preset | Light | Year length for amber-hollow, tavu-mirel, saffron-deep, low-kettle, ü-ring (hours) |
| --- | --- | --- |
| bishop | orbital | 31.4, 17.9, 31.8, 25.2, 15.5 |
| great | squares | 29.5, 14.5, 29.9, 22.6, 11.9 |
| orbital | orbital | 31.4, 17.9, 31.8, 25.2, 15.5 |
| small | orbital | 31.4, 17.9, 31.8, 25.2, 15.5 |
| tuned | orbital | 31.4, 17.9, 31.8, 25.2, 15.5 |
| islandThree, islandThreeBanded, rama, heavensRiver | artificial | 15.7, 8.9, 15.9, 12.6, 7.8 |

So a whole migration year is between a working day and a day and a half of real time, not a
month. Design 58 asked for the stage count to follow from this: 4 stages when the year is 12
hours or less, 5 up to 36 hours, 6 beyond. The herd spends 40% of the year gathered at its
stages and walks the rest, so on amber-hollow (31.4 h) each stage window is about 2.5 hours and
each walk about 4.7 hours; on a 7.8 hour ring the windows are 47 minutes. Whether that is the
right length for "something to come back to over days" is Paul's to say once he has tried it
(choice FM1); the code only needs `DWELL_SHARE` and `stageCountFor` changed, or a journey could
span several years.

## How a journey is made

1. The flow is the ecology module's own: `sampleMigrationFlowInto` on an ecology grid, with the
   season forcing of the ring time asked about (`evalSeasonForcing(cycle, timeS, 1)`, the same
   phase the sim's fauna uses). The grid is the ring's grid as generated (4,096 cells, warmed up,
   never stepped), cached per ring context. It is not the grid the sim steps, so a journey does
   not change with what happened in a play session, and any machine gives the same one.
2. A wintering ground is looked for near `opts.near` (default: the ring origin on the centre
   line), on rings out to 40 km, because many landing grounds are out at sea. The traveller is
   the land grazer or browser the grid holds most of there. A second journey takes another
   species and another wintering ground.
3. For each leg, the flow at the herd's place and the middle of the leg's time gives a direction.
   The herd goes to the most interesting standable place about one leg down the flow: notable
   features first (shore, waterfall, ridge, vista, peak, basin, canyon, by score), then plain
   ground on a fan of headings. A leg must go with the flow (cosine at least 0.2). If nothing can
   be reached at full length it tries half and a quarter; if still nothing, the herd stays.
4. Stage kinds: first `wintering`, last `winter-refuge`, the one nearest high summer
   `summer-grounds`; the others `crossing` (a river on the way in, or a shore or waterfall),
   `pass` (peak, ridge, vista, or higher than both neighbours) or `gathering`.
5. `herdAt` needs only the journey: at a stage for its whole window (spread 250 m), walking
   straight to the next in between (spread up to 900 m). `JOURNEY_WITH_HERD_M` is 2,000 m.

The year starts when spring starts (`phaseQ16 = 0`), and next year's journey is the same places
one year later: the wintering ground does not move.

## What was learned

- Standable ground is rare at a point. Around the origin of `bishop/tavu-mirel` 93% of a 10 km
  square is sea, and on land most single points fail the 0.88 slope limit measured over one
  metre. A stage is found by probing rings of 20 to 800 m around a candidate. Notable features
  are by far the best source of standable places.
- Rings are mostly small islands at walking scale (ocean fraction 0.46 to 0.72 on the presets
  tried). A herd that could not cross water would not go anywhere, so a leg may cross open water
  at up to half its samples (herds swim). The marker therefore crosses bays in a straight line.
  `crossesWater` says so per stage.
- Five of 27 preset rings tried have no land within 40 km of the origin (`orbital` x3,
  `tuned/amber-hollow`, `great/tavu-mirel`), so they give no journey there. The sim passes the
  player's own place as `near`.
- The flow field saturates: `listActiveMigrationCorridors` returns intensity 1.00 for most cells
  at this grid size and breaks ties by column, so its ranking is not useful for choosing where a
  journey starts. Journeys sample the flow at the herd's own place instead.
- `featuresNear` costs about 100 ms at 3 km radius and about a quarter of that at 1.5 km, which
  is the cap used.

## One ring's journeys, with a map

`heavensRiver/amber-hollow`, year 0, 42 km by 14 km around the origin (`@`). `~` sea, `.` land,
`^` above 600 m. Journey 1 is `*` with stages `1` to `5`; journey 2 is `o` with stages `A` to
`E`. Along the ring runs left to right.

```
~~....~..............^^^...^.....^^^^^^..^.^^^....^^..^.....~~~~~..~~~~~~~~~
~....^...^.^.^^.....^..^^^^^...^^^^^^^^^^^^^^^^^^^^.^.^.....~.~~~...~~~~~~~~
~~.^........^.^.^........^^^..~..^^^^^^^^^^^^^^^^^^.^^^.....~.~.....~~~~~~~~
..^^...~~~............^^^.^^.......^^^^^^^...^^^^^^...^^..............~~~~~~
^^...^.~~~.....~.^.........^.....^^^^^^^^^^^.^^^^^^...^^^^....~~.....~~~~~~~
^....^.~~~~~.^...^^^^^^^^..^^^^^^^^^^^^^^^^^^.^^^^^^^^^..^..~.~~.....~~~~~~~
~~...^^~~~~~~.^^......oE^...^^^^^^^.^...^^^^^^^^^^^^^^.....~~.~~....~~~~~~~~
~~~~~.^.~~~~~....~~~ooo.^..**5^^^^.....^^^^.^.^^^^^^^^..~...~~......~~~~~~~~
~~~~~....~~~~~~.^~ooo~~.^***.^^^^..^.~.^......^^^^^...^.~....~~~.....~~~~~~~
~~~~~.~...~~~...ooo~~~~***..^^^...^^..^^......^^^^^.............~.~..~~~~~~~
~~~~.~~~....~~ooo^.~.***.....^....^^..^^^.....^^^^....~........~~~~~.~~~~~~~
~~~~~.~~....ooo.^^.**.^........~~.^^^^^^^^.^.^..^^...~~~........~...~.~~~~~~
..........ooo^^.^***^.^...^^^.~~..^^^^^^^^^^^.ooooooooooooooA.........~~~~~~
.....^..ooo..^^*ooooooooCooooooooooooooooooBooo...^^....^^^......@...~~~~..~
.....~Doooooooooo^.........^^..~~~.^^....^^...***2*****....^.....~~..~~~~~.~
..~~~~~..^.~4*****....~~...^^^..~..^^^..******~~~..^^..********...~.~~~~~~.~
...~~~~.~..~~...^^********^^^^^....******.......~...^^^~...^^^*****1.~~~~...
..^...~~..~......^........****3****^^^^....~.........^......^^.....~~~~~~..~
........~~~......^.......^^.^^^^^^.^^^^^^...^^^^^....^^...........~~~~~~...~
```

```
y0-l1-v1, year 15.7 h
  1 wintering        Blue shelf, 1 m     hours 0.0 to 1.3
  2 gathering basin  Blue shelf, 140 m   hours 3.6 to 4.9
  3 summer-grounds vista  Blue shelf, 1085 m  hours 7.2 to 8.5   water on the way
  4 crossing shore   Blue shelf, 86 m    hours 10.8 to 12.1  water on the way
  5 winter-refuge    Blue shelf, 800 m   hours 14.4 to 15.7  water on the way
y0-l1-v0, year 15.7 h
  A wintering        Blue shelf, 414 m   hours 0.0 to 1.3
  B pass vista       Blue shelf, 1204 m  hours 3.6 to 4.9    water on the way
  C summer-grounds vista  Blue shelf, 303 m  hours 7.2 to 8.5
  D crossing shore   Blue shelf, 40 m    hours 10.8 to 12.1
  E winter-refuge    Blue shelf, 903 m   hours 14.4 to 15.7  water on the way
```

## Measurements

- `migrationJourneys`, cold, `small/low-kettle`, two journeys, including building the 4,096 cell
  ecology grid: 61.7 ms normalised, 173.6 ms raw in the cloud container (`measureBudget`, 3
  rounds). Budget set at 400 ms; the test fails only at ten times that. Other presets measured
  by hand: 96 to 617 ms raw cold (the slow ones search far for land).
- `herdAt` allocates one small object and does no ring work.
- 13 tests, 27 preset rings (9 presets by 3 names), 22 with journeys, 43 journeys. Every moving
  leg goes with the flow field at its own place and season.

## Left unfinished or not done

- The herd is a marker and a rule, not animals. What is on screen at a stage is whatever the
  fauna cells put there; design 58's risk about thin herds at a stage stands and belongs to
  #4948 or a follow-up.
- Routes are straight lines between stages and can cross open water.
- The summer grounds are named by the calendar, not by being the farthest or best place.
- No worker message: the sim can call the functions directly (it already imports worldgen).
