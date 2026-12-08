# Close M1 integration with the GPU budget misses as known issues

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul (decision card, 11:20 UTC)

## Context
Task `m1-integration` (#40) asks for every plan-section-1 criterion to pass. On Paul's Mac
(Apple, Metal 3), the second real-GPU run (PR 290, at `3003e59`) found the following:
- Render CPU and the sky pass are within budget.
- The atmosphere pass is over budget in 3 of 4 scenes, and terrain is over in 1 of 4.
- There are no long frames.
- `ui.update` p95 is 3.08 ms in one scene.
- Whole-frame 60 fps is not measured, because no frame-interval metric exists.

M1's question is which ring a new player sees first. Paul answers it by eye, and the answer
doesn't depend on these numbers.

## Decision
Close #40. Acceptance items A (60 fps) and B (main thread) are recorded as known issues in
`demos/m1-stand-on-the-ring/README.md`. The rest of the work is tracked on its own:
- #267: frame-interval metric.
- #277: `ui.update`.
- #278 and PR 280: terrain.
- The atmosphere pass is over its 1 ms budget (see `results.md`).

## Consequences
- M1 is done for the purpose of choosing the first ring (open decision D1).
- The perf items no longer block milestone sign-off.
