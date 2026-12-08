# Close M1 integration with the GPU budget misses as known issues

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul (decision card, 11:20 UTC)

## Context
Task `m1-integration` (#40) asks for every plan-section-1 criterion to pass. The latest
real-GPU run on Paul's Mac (Apple, Metal 3, 1080p, at `4378cf8`, `demos/m1-stand-on-the-ring/results.md`)
found the following:
- Terrain is within budget in every scene (PR 280 closed #278).
- The atmosphere pass is over its 1 ms budget in all 4 scenes (1.28-1.74 ms p95). #295
  traces this to the native-1080p bandwidth floor; it passes at 720p.
- Sky (1.58 ms) and render CPU (3.48 ms) are each just over in one scene.
- Three scenes had one main-thread long frame of 51-58 ms.
- Whole-frame 60 fps is not measured, because no frame-interval metric exists (#267).

M1's question is which ring a new player sees first. Paul answers it by eye, and the answer
doesn't depend on these numbers.

## Decision
Close #40. Acceptance items A (60 fps) and B (main thread) are recorded as known issues in
`demos/m1-stand-on-the-ring/README.md`. The rest of the work is tracked on its own: #267
(frame-interval metric), #295 (atmosphere at 1080p, with M1.5 internal resolution scaling,
#157) and #277 (main-thread long frames).

## Consequences
- M1 is done for the purpose of choosing the first ring (open decision D1).
- The perf items no longer block milestone sign-off.
