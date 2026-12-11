# 2026-12-11: worldgen-vista-hunt (#4943)

Tool: Claude Code (Fable 5.2), Paul's Claude project, thread "Build vista hunts".

Task: `docs/tasks/worldgen-vista-hunt.md` (idea G7, design 57). Flag-only; no flag default
changed and nothing on the page calls this yet.

## What I did

- New folder `packages/worldgen/src/vista-hunts/`: `vistaHunt(ctx, dateUTC, light, options?)`
  returns `{ template, place, window, clue, plainClue, tolerance }` plus `subject`, `date`,
  `dayIndex`, `ringKey` and one `solution` (a pose and a time that solve it).
- Six templates as data (`templates.ts`): `star-goes-dark`, `arch-in-still-water`,
  `first-light`, `noon-summit`, `night-watch`, `last-light`. Each is a light phase (rising,
  falling, noon, dark), a subject to frame (the star or the arch) and a search strategy (which
  feature kinds fit, and whether to look around the landing ground or at sector landmarks first).
- The predicate over (pose, time) is `vistaFacts` / `vistaHolds` (`predicate.ts`): within
  `tolerance.distanceM` of the place, local day fraction inside the window, camera within
  `tolerance.aimRad` of the subject. `vistaFacts` reports each part separately so
  `sim-vista-check` can say what is missing; it adds field of view and line of sight.
- The window (`window.ts`) is found by sampling 240 points of one local day of star visibility
  at the place, so it works for shadow squares, an orbital star and built light alike. It is a
  range of local day fraction and comes round every day; `startTimeS`/`endTimeS` are one
  occurrence. The sim clock is per session and can be scrubbed, so "this afternoon" is a time
  of the ring's day, not of the wall clock.
- Never unsolvable: templates are tried in the day's order; if none finds both a place of its
  kind and its light, the hunt is the star at its height (midday exists under any light) over
  any feature in reach, and with no feature at all, over the landing ground itself
  (`place.kind === 'landing'`).
- Per ring per UTC day (choice VH1): the day index seeds everything. Templates are dealt in
  shuffled blocks of six, so no two days running share a template and all six appear within any
  eleven days.

## Things the next tasks need to know

- **Light is passed in.** The task file lists `packages/light` under Consumes, but
  `@arcward/worldgen` and `@arcward/light` are both layer 4 and may not import each other
  (`tools/check/src/layers.ts`). So `vistaHunt`, `vistaFacts` and `vistaHolds` take a `VistaLight`
  argument with the signatures of `@arcward/light`; the caller passes
  `import * as light from '@arcward/light'`. This follows `WeatherLightHint` in
  `worldgen/src/weather`. Consequence: there is no worldgen worker job for hunts, because
  functions cannot be posted to a worker. `@arcward/sim` depends on both packages, so the sim
  worker is the natural place to call it. Tests here use a stand-in light with the same
  conventions (`test-light.ts`); the real light functions are first exercised in
  `sim-vista-check`.
- **Feature names are not in the clue text.** `@arcward/address` is not a dependency of
  worldgen (adding one changes the lock file). The clue names the province style
  (`ctx.provinceStyles[..].data.name`) and the kind of place; `place.nameSeed` and
  `place.feature` are there so the web can show the feature's name once the hunt is solved.
- The date is `YYYY-MM-DD`, milliseconds, or a Date (anything with `getTime`). `new Date` is
  banned in generation packages, so the day arithmetic is done by hand.
- Places are measured from `options.start`, default the ring origin on the centre line.

## Measurements

`pnpm vitest run --project node src/vista-hunts` in a cloud container (shared CPU):

- `vistaHunt` with a fresh ring context each call, `great/amber-hollow`: 12.5 ms best round
  (`measureBudget`, 4 rounds after 1 warm-up). Budget 200 ms; the test fails at 2000 ms.
- First call in a cold process: 80 to 230 ms (JIT and the first `sectorFeatures`), 13 to 90 ms
  after that. An empty (open sea) sector costs about 1 ms.
- 200 ring and date pairs over the 9 presets (5 ring classes, 4 cylinders) and 5 ring names:
  a hunt every time, all six templates seen, 4.2 s for the whole sweep.

## Seven days on two rings

Stand-in light (see above). Format: ring, date, [template, kind, distance from the landing
ground, tolerance, time taken], the clue, the plainer clue.

```
HUNT small/tavu-mirel 2026-12-11 [night-watch, peak, 299481 m away, tol 255 m, 152 ms]
  The arch burns over a peak somewhere in Blue shelf country, in the dead of night.
  Look for a peak about 300 km spinward of the landing ground, in Blue shelf country. Stand within 255 m of it in the dead of night (from 94% to 6% of the local day, counted from midnight) and point the camera along the ring at the arch.
HUNT small/tavu-mirel 2026-12-12 [noon-summit, peak, 158050 m away, tol 249 m, 46 ms]
  The star stands at its height over a peak somewhere in Needle sea country, around midday.
  Look for a peak about 200 km across the ring from the landing ground, in Needle sea country. Stand within 249 m of it around midday (from 46% to 54% of the local day, counted from midnight) and point the camera at the star.
HUNT small/tavu-mirel 2026-12-13 [arch-in-still-water, shore, 979 m away, tol 65 m, 195 ms]
  The arch lies doubled in still water beside a shore somewhere in Needle sea country, in the dead of night.
  Look for a shore about 1 km across the ring from the landing ground, in Needle sea country. Stand within 65 m of it in the dead of night (from 94% to 6% of the local day, counted from midnight) and point the camera along the ring at the arch.
HUNT small/tavu-mirel 2026-12-14 [star-goes-dark, canyon, 158491 m away, tol 227 m, 35 ms]
  The star goes dark above a canyon somewhere in Needle sea country, at dusk.
  Look for a canyon about 200 km across the ring from the landing ground, in Needle sea country. Stand within 227 m of it at dusk (from 73% to 77% of the local day, counted from midnight) and point the camera at the star.
HUNT small/tavu-mirel 2026-12-15 [noon-summit, ridge, 498160 m away, tol 252 m, 55 ms]
  The star stands at its height over a ridge somewhere in Blue shelf country, around midday.
  Look for a ridge about 500 km spinward of the landing ground, in Blue shelf country. Stand within 252 m of it around midday (from 46% to 54% of the local day, counted from midnight) and point the camera at the star.
HUNT small/tavu-mirel 2026-12-16 [last-light, peak, 1999 m away, tol 63 m, 158 ms]
  The last light leaves a peak somewhere in Needle sea country, at dusk.
  Look for a peak about 2 km across the ring from the landing ground, in Needle sea country. Stand within 63 m of it at dusk (from 73% to 77% of the local day, counted from midnight) and point the camera at the star.
HUNT small/tavu-mirel 2026-12-17 [arch-in-still-water, shore, 934 m away, tol 65 m, 131 ms]
  The arch lies doubled in still water beside a shore somewhere in Needle sea country, in the dead of night.
  Look for a shore about 900 m across the ring from the landing ground, in Needle sea country. Stand within 65 m of it in the dead of night (from 94% to 6% of the local day, counted from midnight) and point the camera along the ring at the arch.
HUNT great/amber-hollow 2026-12-11 [last-light, peak, 1584 m away, tol 60 m, 74 ms]
  The last light leaves a peak somewhere in Blue shelf country, as a shadow square takes the star.
  Look for a peak about 2 km spinward of the landing ground, in Blue shelf country. Stand within 60 m of it as a shadow square takes the star (from 72% to 82% of the local day, counted from midnight) and point the camera at the star.
HUNT great/amber-hollow 2026-12-12 [first-light, canyon, 1347 m away, tol 57 m, 59 ms]
  First light finds a canyon somewhere in Blue shelf country, as the shadow square slides off the star.
  Look for a canyon about 1 km spinward of the landing ground, in Blue shelf country. Stand within 57 m of it as the shadow square slides off the star (from 18% to 28% of the local day, counted from midnight) and point the camera at the star.
HUNT great/amber-hollow 2026-12-13 [night-watch, vista, 5248068 m away, tol 242 m, 21 ms]
  The arch burns over an overlook somewhere in Blue shelf country, in the dead of night.
  Look for an overlook about 5000 km antispinward of the landing ground, in Blue shelf country. Stand within 242 m of it in the dead of night (from 94% to 6% of the local day, counted from midnight) and point the camera along the ring at the arch.
HUNT great/amber-hollow 2026-12-14 [arch-in-still-water, shore, 2099 m away, tol 65 m, 58 ms]
  The arch lies doubled in still water beside a shore somewhere in Blue shelf country, in the dead of night.
  Look for a shore about 2 km spinward of the landing ground, in Blue shelf country. Stand within 65 m of it in the dead of night (from 94% to 6% of the local day, counted from midnight) and point the camera along the ring at the arch.
HUNT great/amber-hollow 2026-12-15 [night-watch, peak, 15599659 m away, tol 221 m, 23 ms]
  The arch burns over a peak somewhere in Bloom downs country, in the dead of night.
  Look for a peak about 20000 km spinward of the landing ground, in Bloom downs country. Stand within 221 m of it in the dead of night (from 94% to 6% of the local day, counted from midnight) and point the camera along the ring at the arch.
HUNT great/amber-hollow 2026-12-16 [arch-in-still-water, shore, 2538 m away, tol 65 m, 56 ms]
  The arch lies doubled in still water beside a shore somewhere in Blue shelf country, in the dead of night.
  Look for a shore about 3 km spinward of the landing ground, in Blue shelf country. Stand within 65 m of it in the dead of night (from 94% to 6% of the local day, counted from midnight) and point the camera along the ring at the arch.
HUNT great/amber-hollow 2026-12-17 [noon-summit, peak, 21312180 m away, tol 219 m, 13 ms]
  The star stands at its height over a peak somewhere in Blue shelf country, around midday.
  Look for a peak about 20000 km spinward of the landing ground, in Blue shelf country. Stand within 219 m of it around midday (from 46% to 54% of the local day, counted from midnight) and point the camera at the star.
```

## Left unfinished, and what I would look at next

- On a great ring the sector landmarks are thousands of kilometres away (a sector is about
  10,000 km). Design 57 says big rings get hunts that span days; `first: 'walk'` templates stay
  within 3 km of the landing ground. Nothing limits the far ones yet.
- The plainer clue gives a rough distance and direction ("about 300 km spinward"). That is not
  a coordinate, but if it reads as too much help, it is one line in `clues.ts`.
- Weather and animal templates (design 57, "with the Living Ring on") are not here.
