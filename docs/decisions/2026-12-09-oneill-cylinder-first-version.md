# O'Neill cylinder worlds: closed ends and window bands in the first version

- Status: accepted
- Date: 2026-12-09
- Decided by: Paul (card, 14:42 UTC: "Closed ends and window bands now")
- Answers: `docs/questions/2026-12-09-oneill-cylinder-scope.md` (in pull request 2219)

## Context
Design section 36 (pull request 2219) proposes making the ring geometry parametric so a
world can be a closed O'Neill cylinder such as Island Three or Rama. The scope question
offered: closed ends only; closed ends plus land and window bands; size presets only.
Contract PR 2381 adds optional `ends`, `bands` and `generator` to `RingSpec`.

## Decision
The first version has both closed end caps and alternating land and window bands with
mirrors (the Island Three look).

Not chosen: closed ends first with bands as a second step (the planning thread's
recommendation, and what Antigravity had reported as approved); size presets only; not
now.

## Consequences
- The ring stays the default world. Existing `/r/<ring>` worlds must stay bit-for-bit
  the same: `ends` defaults to `rim`, `bands` to 1, `generator` to `ring-v1`.
- Cylinders are a world type chosen by ring spec, built behind a flag until Paul has
  walked one. Nothing about them is on by default.
- Raw WebGPU only (decision `2026-12-09-own-renderer-for-models`). Window bands need
  new lighting (sun through window strips via mirrors) and terrain masking; these get
  their own budget lines in `@arcward/core` before the render work merges, and the frame
  budgets hold: a cylinder that misses them stays behind its flag.
- Order of work: M3 "The Living Ring" is still the planned milestone after M2
  (decision `2026-12-09-m3-living-ring-before-m4`). Cylinder tasks are written as small
  parallel tasks and run alongside; they do not displace M3 tasks.
- Task files follow once design section 36 merges.
