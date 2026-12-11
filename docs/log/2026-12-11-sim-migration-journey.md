# 2026-12-11: sim-migration-journey (#4947, idea G8 Follow the migration)

Claude Code (Fable 5.2), thread "Build follow the migration". Pull request 5113.

## What was built

`packages/sim/src/journeys/`:

- `JourneyTracker`: `offerJourneys(journeys)`, `joinJourney(id, nowS)`, `leaveJourney()`,
  `journeyState()`, `update(pos, nowS)`, `onJourneyEvent`, `snapshot()` and `restore()`.
  Built like `LapTracker`: pure, no World and no clock of its own, so it runs on the page next
  to the journal and lap logs and is fed the sim's view.
- Events: `stageWitnessed` (once per stage) and `journeyFinished` (once per journey).
- `journeyChapterRequest` / `recordChapterInJournal`: the journal chapter for a witnessed stage.
- `journeysOnOffer(ctx, nowS, near)`: the journeys of the ring year that holds now, near the
  player.
- `sanitizeJourney`: a checked copy of a stored journey.

Nothing calls it yet; the page task (#4948) does, behind `?flags=follow-migration`.

## Rules, as built

- **Witnessed** means within the journey's `withinM` (2,000 m) of the herd at any moment inside
  a stage's window. The herd stands at the stage for the whole window, so the distance is to
  the stage's place. It counts once; any way of being there counts (walking, gliding, flying).
- **One journey at a time.** Joining a second is refused until the first is left.
- **Joining late is fine.** Stages already past stay unwitnessed; there is no catching up on a
  stage whose window has closed, only on the ones down the trail.
- **Finished** when the last stage is witnessed or the year ends. The journey stays joined, for
  its last page, until the player leaves it. Leaving puts it in the records (16 kept per ring)
  if at least one stage was witnessed.
- **Time is ring time.** Callers pass `ringNowS(clock)` (`view.ringNowS` on the page), never
  the previewed time of day (#5080 is about other sim readers that still do).
- **The snapshot holds the whole joined journey**, so a reload needs no generator and a later
  change to the generator cannot move a journey someone is on. Restoring checks every field and
  copies only known ones; a snapshot for another ring, version or circumference is refused.

## What was learned

- The worldgen journeys could carry `-0` in a feature reference's `j` (from
  `Math.round(-0.3)`), which a JSON round trip turns into `0`. Found by the reload test. Fixed
  in `packages/worldgen/src/journeys/journeys.ts` (one line, my own file from #4946, with a
  test) and guarded in `sanitize.ts`.
- The field journal has no entry kind for a journey chapter (issue #5115). Chapters are
  written as pinned `landmark` entries tagged by stage kind for now.

## Measurements

- 14 tests, 1.7 s. One of them walks a real journey on `heavensRiver/amber-hollow` with the
  herd from a mid-year join to the year's end and witnesses every stage still to come.
- `update` allocates nothing unless a stage is witnessed or the journey finishes.
  `journeyState()` allocates and is meant for the page's own pace, not every tick.

## Left unfinished

- No worker message. The tracker runs on the page; if it later moves into the sim worker it
  needs additive `core` messages (a `contract` pull request).
- A journey kind in the journal (#5115).
