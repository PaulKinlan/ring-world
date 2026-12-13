# 2026-12-13 Survival mode design (design 75)

Tool: Claude Code (Opus 5.5), project thread "Design survival mode and its tone".

## What I did
- Read 27 (survival outline), 20 (core loop), 61 (ring time), the 2026-12-09 survival question
  and its decision (opt-in gentle survival), and the tone-per-ring decision.
- Surveyed the survival code already behind `?flags=survival`: `packages/sim/src/survival`,
  `packages/sim/src/inventory`, `packages/ui/src/panels/survival`, `apps/web/src/survival`,
  `packages/audio/src/survival`.
- Wrote `docs/design/75-survival-mode.md` and the question file
  `docs/questions/2026-12-13-survival-mode-design.md` (SM1 to SM5). Pointed 27 at 75 and added
  75 to the design index.

## What I learned
- Ring days are 4 h to 48 h of real time (8 days on great rings) and ring time is real, so
  survival has to run needs on play time and cannot skip nights by sleeping.
- The built tuning paces one meal per 86,400 s of play time, so no need is ever felt. Section 4
  of 75 proposes 25 min per drink and 75 min per meal of play.
- Death today respawns in place and keeps everything; food items are hard-coded rather than
  native life.

## Left unfinished
- Waiting on Paul's answers to SM1 to SM5. After that: decision record, task files and issues
  from section 13 of 75.

## Later the same session
- Paul chose the recommended option on all five cards (22:27 to 22:28 UTC). Wrote decision
  `docs/decisions/2026-12-13-survival-mode-design.md`, marked the question answered, and wrote
  ten task files (waves 47 to 50, listed in 75 section 13). Waves 42 to 45 are used by designs
  72 to 74 and 46 by a label, so survival starts at 47. Issues wait for Paul to accept design 75.
