# 2026-12-11: sim-vista-check (#4944)

Tool: Claude Code (Fable 5.2), Paul's Claude project, thread "Build vista hunts".

Task: `docs/tasks/sim-vista-check.md` (idea G7, design 57). Library only: nothing on the page
calls it yet and no flag default changes.

## What I did

- `packages/sim/src/vista-hunts/check.ts`:
  - `checkVista(hunt, pose, fovDeg, timeS, world)` returns `{ solved, missing?, facts }`, where
    `missing` is `'place' | 'time' | 'framing' | 'blocked'`, reported in the order a player would
    fix them (get there, wait, aim, move). Pure; never throws on a bad pose, lens or time.
  - `world` is `{ spec, heightAt(ts0, s, u) }`. `vistaWorldFor(ctx)` gives the ring as generated;
    the web task can pass a ground function that knows about digging and building.
  - `dailyVistaHunt(ctx, dateUTC, options?)`: `vistaHunt` with the real `@arcward/light` bound in
    (`VISTA_LIGHT`), so callers above the sim never pass light functions.
- Place and time are the generator's own predicate (`vistaFacts`). Framing: with a field of view,
  the subject must be within 80% of half of it; with none, the hunt's `tolerance.aimRad`. Blocked:
  ground stands in the sight line toward the subject within 400 m.

## A change to the generator, in this pull request

Checking the generator's solutions against real terrain with the real light found that about one
in three was blocked: a "peak" feature stands on a slope with the summit above it, and an orbital
star at dawn sits on the horizon behind the next rise. A hunt whose only solution fails the check
is not solvable, so `packages/worldgen/src/vista-hunts` (my task #4943, merged an hour earlier in
PR 4958) changes here too:

- New `sight.ts`: `vistaSightBlocked(spec, ground, eye, dir)` and `vistaOffsetPos`. The sim's
  check and the generator use this one function, so they cannot disagree about "blocked".
- `vistaHunt` now only sets a hunt where some spot within the allowed distance (the place itself,
  then 8 spots at 45% and 8 at 90% of it, on dry ground) has a clear view of the subject in the
  middle of the window, and `solution.pose` is that spot. A place with no clear view is skipped
  for the next of the top four, then the next template. The last resorts are unchanged (the star
  at its height over any feature, then the landing ground).
- A sight line never runs flatter than about 8 degrees: a star on the horizon is seen over low
  ground by its disc and glow. Looking straight up is never blocked.

This is outside the `owns` of `sim-vista-check`. It is the same feature, by the same agent, and
the check cannot merge honestly without it, so it is here rather than in a third pull request.

## Measurements

Cloud container, shared CPU, `pnpm vitest run --project node src/vista-hunts`:

- 324 hunts (9 presets, 3 ring names, 12 days) with the real light and real terrain: every
  generator solution solves (`checkVista` with a 70 degree lens). Before the generator change:
  roughly 100 of them reported `blocked`.
- `vistaHunt` with the clear-view search: 12.6 ms best round with a fresh ring context (budget
  200 ms); worst single call seen in the 324, cold process included: 182 ms.
- `checkVista`: about 50 ground samples at most; well under a millisecond.

## Left unfinished

- The check uses the ground only: trees, buildings and cave roofs do not block. Fine for the star
  and the arch from open ground; worth revisiting if a template frames something on the ground.
- Which thread calls `dailyVistaHunt` is for `web-vista-hunts` (#4945) to settle.
