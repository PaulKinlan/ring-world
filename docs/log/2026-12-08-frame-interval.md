# 2026-12-08: frame interval metric (#267)

Claude Code (Opus 5.5), thread "Measure frame rate for 60 fps".

## What I did

- `packages/render/src/frame/interval.ts`: `FrameIntervalMeter` records the time between
  render-worker requestAnimationFrame callbacks into the obs hist `render.interval`.
  The first frame and gaps over 1 s (a hidden tab, a paused loop) are not recorded; long
  frames under 1 s are. Allocation-free. Node tests in `interval.test.ts`.
- `packages/render/src/worker.ts`: the rAF loop feeds the meter before each frame.
- `apps/web/src/bench/collect.ts`: `render.interval` counts as a whole-frame (thread)
  metric, not a render phase, so `pnpm bench` lists it under threads and compares it
  against `main` like `render.frame`. Test in `bench.test.ts`.
- `tools/bench/gpu-checks/m1-integration.ts`: budget `render.interval` p95 18 ms.

## Choice made (proposed, reversible)

The budget is 18 ms, not 16.7 ms. At 60 Hz every interval is about 16.7 ms and a missed
refresh makes one of 33 ms, so p95 under 18 ms means fewer than 1 frame in 20 missed its
refresh. 16.7 exactly would fail on vsync jitter and on the obs histogram's bucket width
(about 8%) even when no frame is dropped. On a 120 Hz display intervals are 8.3 ms and
pass.

## Left open

- The shared name belongs in `packages/core/src/metric-names.ts`, with `classifyMetric`
  treating `render.interval` as a whole-frame metric (budget `total`, 16.6 ms) rather than
  a render phase (budget `renderCpu`, 3 ms). That is a contract change, asked of the
  planning thread. Until it lands the name is a local constant in `interval.ts`, and the
  perf HUD shows `interval` among the render phases against the 3 ms budget.
- No real-GPU number yet: the next `pnpm bench --gpu-check m1-integration` on Paul's Mac
  reports it. This container cannot run browser tests.

## Checks

- `vitest` node tests: render 89/89, web 45/45 (incl. the new collector test), interval 5/5.
- `turbo typecheck lint` for render, web and tool-bench: pass.
- tool-bench `visual.test.ts` fails here and on `main` alike: the container's Chromium
  build does not match Playwright (known; CI runs it).
