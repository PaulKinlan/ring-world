# 2026-12-10 M1 MacBook performance audit and lighter-graphics-offer (#4569)

Tool: Claude Code (Fable 5.2), project thread "Make the game run smoothly on M1 Macs".

## Why

Paul's friend opened arcward.app on an M1 MacBook and found it "really sluggish". Paul asked
for an audit of the renderer that does not lower fidelity, with each finding either fixed or
written up as an issue another agent can pick up, and for the slowness to be detected and
the lower graphics version offered.

## What the audit found

The per-pass GPU work has had a lot of attention already (the Metal 3 scoreboards, #736,
#794, #2280). The gap is above the passes: which tier and how many pixels a machine gets.

1. **A laptop GPU gets the hero tier.** `startQuality` (`apps/web/src/quality.ts`) picks
   `low` only for a coarse pointer, so every Mac starts on `high`: 96 cloud steps, four
   2048 px shadow cascades, GTAO, contact shadows, full-resolution reflections. Issue #4573.
2. **Pixels are capped by DPR, not by count.** A MacBook Air at its default scaling draws
   2880x1800 on `high`, 1.4 times the hero tier's 2560x1440 design and 26% more pixels than
   its own 2560x1600 panel; a 5K screen draws 14.7 MP. The dynamic resolution floor is a
   fraction of that output, so it cannot make up for it. Issue #4572.
3. **Nothing noticed.** Dynamic resolution reaches the hero floor (0.75) in about 2.5 s and
   then stays over budget silently; the resolution governor runs on phones only; the Low
   setting in Options was not remembered between visits unless `?q=low` stayed in the
   address. Fixed here (the card and the memory); the faster signal is issue #4573.
4. **120 Hz screens have no frame pacing.** Budgets and dynamic resolution assume 60 Hz, so
   a ProMotion MacBook Pro can sit between 60 and 120 with an uneven cadence. From code
   reading, not measured. Issue #4574.
5. **No measurement exists on a base M1-class GPU or at Retina sizes.** Every Apple number
   in this folder is from one fast Mac at DPR 1. Issue #4575.

Already tracked elsewhere and not repeated: `gpu.prepass` at 2.6 to 4.7 times its budget and
`gpu.terrain` on cliffs (#794, #2280, scoreboard v4).

Looked at and left alone, with the reason:

- `powerPreference: 'high-performance'`, opaque canvas, `bgra8unorm` preferred format: right.
- GPU timer: one frame in four is timed, readback through a ring of three buffers: cheap.
- Render worker CPU: 1.2 to 2.1 ms p50 on the fast Mac; an M1 core is slower but this stays
  well under a frame.
- `genWorkerCount` gives an 8-core M1 four worldgen workers beside main, render, sim and
  audio, on four fast and four slow cores. It may cause hitches while new terrain loads,
  but I have no measurement, so no issue: worth a look when #4575's numbers exist.

## An estimate of what the friend saw (not a measurement)

Scoreboard v4 (`2026-12-09-perf-2280-metal3-gpu-scoreboard-v4.md`): bare `/` at 2560x1440
`high` takes 5.1 ms of GPU time p50 on flat land and 8.8 ms facing cliffs; 1920x1080 `low`
takes 2.0 ms. A base M1 GPU is roughly a quarter to a third of that machine's. On the
MacBook Air, `high` at the dynamic resolution floor draws 2.92 MP internally (the benchmark
drew 3.69 MP) and 5.18 MP in the output passes: about 15 to 30 ms a frame, so 30 to 50 fps
on flat land and under 30 near coasts and cliffs. `low` on the same screen draws 1.05 to
1.64 MP internally and comes out near 7 ms, which holds 60. So the laptop tier should fix
it for that machine; #4575 is there to replace this estimate with numbers.

## What I did

- `apps/web/src/perf-offer/detector.ts`: `createSlowFrameDetector`. Pure; fed 5 s
  `render.interval` windows (count, p95, span). Slow = under 0.75 of the target rate and p95
  at least 1.5 target intervals; three in a row trigger; two warm-up windows; under 10
  frames is a pause; target is 60 fps or the display's rate if lower.
- `apps/web/src/perf-offer/memory.ts`: the answer in localStorage
  (`arcward.lighter-graphics.v1`); "keep" expires after 30 days.
- `apps/web/src/perf-offer/card.ts`: the card. Non-modal, takes no focus, stops its own
  pointer and key events from reaching the game, says "Press Esc to free the pointer" while
  the pointer is locked.
- `apps/web/src/perf-offer/offer.ts`: `configureOffer` (a remembered "low" starts the visit
  on `low` unless the link has `?q=` or boot already chose) and `applyOffer` (sink on the
  hub, visibility reset, quality listener, refresh probe). A quality change from Options
  counts as an answer too.
- `apps/web/src/flags/lighter-graphics-offer.ts`: `defaultEnabled`, so no edit to
  `SKELETON_DEFAULT_FLAGS`.
- Outside `owns`, one line: `no-lighter-graphics-offer` in the skeleton plumbing test's
  list, whose flag list check must stay exact.
- Proposed decision `2026-12-10-lighter-graphics-offer`; a paragraph in design 34; task
  file `docs/tasks/lighter-graphics-offer.md`.
- Issues #4572, #4573, #4574, #4575.

## Checks

- 26 new tests: 10 detector traces, 4 memory, 12 in Chromium for the card and the wiring.
- `pnpm check` on the pull request's last commit (see the pull request comment).
- Not checked on a real GPU: the thresholds. In this container WebGPU is SwiftShader, which
  presents a few frames per 5 s window on the full page, so every window counts as a pause
  and the card rightly never shows; the wiring is tested with a stand-in app instead.

## Left for later

- The thresholds (45 fps, 15 s) are a first guess: `quality.offer` events will show how
  often the card appears and what players choose.
- Accepting writes `?q=low` into the address bar for that visit (`App.setQuality` does
  that), so a link copied afterwards carries it. Later visits to a clean link start on
  `low` from the memory instead.
- A production telemetry query (which sessions ran slowly, on what) was not possible from
  this session: the database query was not permitted here.
