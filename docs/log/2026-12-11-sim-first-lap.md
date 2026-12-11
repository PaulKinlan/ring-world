# 2026-12-11: sim-first-lap (#4928), idea G3 First lap

Tool: Claude Code (Fable 5.2), thread "Build the first lap".

## The lap table (step 1)

One lap is the ring's circumference (on a cylinder: once around the axis). Times are for
travel with no stops and no detours, at the speeds the code uses today: walk 1.4 m/s and run
5 m/s (`player/capsule.ts`), glider cruise 16 m/s (`soaring/computer.ts`), flycycle cruise
35 m/s and ship cruise 250 m/s (`craft/tuning.ts`), and the ship's speed cap, which is the
larger of 2 km/s and 1.05 times the ring's rim speed. Specs come from `ringSpecFromSeed` with
each preset in `@arcward/ringspec` (`presets` and `cylinderPresets`).

| Preset | Lap | Walk | Run | Glider | Flycycle | Ship cruise | Ship at its cap | Offer a lap |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| islandThree | 20.5 km | 4.1 h | 1.1 h | 21 min | 10 min | 82 s | 10 s | on foot |
| islandThreeBanded | 20.5 km | 4.1 h | 1.1 h | 21 min | 10 min | 82 s | 10 s | on foot |
| rama | 49.2 km | 9.8 h | 2.7 h | 51 min | 23 min | 3 min | 25 s | on foot |
| heavensRiver | 557.1 km | 5 days | 30.9 h | 9.7 h | 4.4 h | 37 min | 5 min | by craft |
| bishop | 6,291.5 km | 52 days | 15 days | 5 days | 49.9 h | 7.0 h | 32 min | by craft |
| small | 31,457.3 km | 260 days | 73 days | 23 days | 10 days | 35.0 h | 1.2 h | by craft |
| tuned | 628,359.2 km | 14 years | 4 years | 455 days | 208 days | 29 days | 5.3 h | by craft |
| orbital | 11,686,641.7 km | 265 years | 74 years | 23 years | 11 years | 541 days | 22.9 h | no |
| great | 961,327,398.9 km | 21,759 years | 6,093 years | 1,904 years | 870 years | 122 years | 9 days | no |

**Recommendation.** No ring offers a lap on foot: the smallest ring preset (`small`) is 260
days of walking. So, as design 53 already said it would in that case, the feature leads with
cylinders and craft laps:

- **On foot:** the two Island Three presets (about four hours walking, a little over one
  running) and `rama` (ten hours walking, under three running). These are the "single sitting
  or a few" laps and the honour.
- **By craft:** `heavensRiver`, `bishop`, `small` and `tuned`. A glider lap of `heavensRiver`
  is under ten hours and also fair to offer.
- **Not offered:** `orbital` and `great`. Even at the ship's speed cap they are most of a day
  and nine days.

The rule in code (`estimateLapTimes(...).offer`): a lap is offered by the slowest honest means
that fits in eight hours (running, then glider, then the ship at its cap), and not at all if
none does. `web-first-lap` should hide "Start a lap here" where `offer` is `null`.

## What was built

`packages/sim/src/lap/`:

- `tracker.ts`: `LapTracker`, one per ring. `startLap(cairnId, cairnPos, simTimeS)`,
  `update(pos, mode, simTimeS)`, `lapProgress()` returning `{ fraction, direction, mode,
  distanceLeftM, ... }`, `abandonLap()`, `onLapComplete(listener)`, and
  `exportSnapshot()` / `importSnapshot()` for reloads. It sums the signed distance round the
  ring the short way each step, so the coordinate seam is not special and walking out and back
  sums to nothing. The lap is complete when the net distance reaches a full circumference and
  the player is within 50 m of the cairn. The mode recorded is the fastest used on any step
  that moved. Cylinders need nothing extra: `s` already runs around the axis.
- `lapModeFor(...)`: sorts view mode, craft tier, gliding and teleports into `foot`, `glider`,
  `craft` or `other`. `other` covers the fly camera, fast travel and teleports, so a lap made
  that way still completes (choice FL1) but is never recorded as on foot.
- `journal.ts`: `recordLapInJournal(log, lap)` writes the journal entry.
- `table.ts`: `estimateLapTimes(circumferenceM, spinMps)`, the table above as code.
- `types.ts`, `public.ts`, and the generated line in `packages/sim/src/index.ts`.

## Things a later reader should know

- **No sim worker system.** The page keeps the cairn and journal logs on the main thread and
  feeds them the sim's view (`apps/web/src/cairns`), so the tracker is a plain class used the
  same way. A `lap/system.ts` would also have needed a line in `core/systems-lazy.ts`, which
  this task does not own. `lapComplete` is the tracker's own event, not a `SimToMain` message,
  so there is no contract change.
- **Journal kind.** The journal's entry kinds are a closed list with no `lap`. The entry is a
  pinned `cairn` entry at the lap cairn, tagged `arch-crossing`, with the lap length as its
  distance. Follow-up issue #4964 asks for a real `lap` kind.
- **Mode `other`.** The task lists foot, glider and craft. I added `other` so the debug fly
  camera cannot earn an on-foot lap.
- **Design 53** now carries the measured result (cylinders and craft laps lead).

## Checked

- `pnpm vitest run src/lap` in `packages/sim`: 13 tests pass. They cover the four the task
  names (forward and back does not complete; the seam, both directions; fastest mode recorded;
  progress survives a reload through JSON) and also: completion both ways round, not completing
  400 m across the width from the cairn, one lap at a time and abandoning, bad snapshots
  rejected with state unchanged, exactness on a ring over a million kilometres round, the
  journal entry, and the offer for every preset.
- `pnpm check`: see the pull request comment.

## Left for web-first-lap (#4929)

The cairn button, the marker on the arch, the HUD ring and the completion moment. Nothing
reads the tracker yet, so this pull request changes nothing a player can see.
