# render-taa: temporal anti-aliasing, upscaling and dynamic resolution (#157)

Tool and model: Antigravity, Claude Fable 5.2 High (`[antigravity fable-5.2-high]`).
Branch: `antigravity/render-taa-157`. Pull request: #346. Task file: `docs/tasks/render-taa.md`.

## Status

In progress. The pass, its tests, the workbench and the GPU check script are written.
The pull request stays a draft until `render-hifi-integration` (#152, PR #368) is on
`main`: until the frame loop provides `ctx.targets` the pass has nothing to resolve in
the game. `contract-render-hifi` (#151) landed during the work; the local mirror it was
staged against is deleted and everything imports from `@arcward/core`.

## What I did

All inside `packages/render/src/resolve/`, plus `packages/render/workbench/resolve.html`
and `tools/bench/gpu-checks/render-taa.ts`.

- `jitter.ts`: Halton (2, 3), 16 phases, centred so a cycle sums to zero exactly;
  `applyJitter` puts it into a view-projection.
- `dynres.ts`: `DynamicResolution`. At most one step of 5% per 30 frames, between the
  tier's limits. Steps down when most GPU samples are over budget, up only when one step
  up is predicted (time scales at most with the pixel count) to stay under 80% of it.
  Without `timestamp-query` it uses frame intervals and only ever steps down.
- `resolve.wgsl` and `pass.ts`: the pass at order 800 behind `?flags=taa`. One
  full-screen pass: 3x3 neighbourhood, nearest-surface motion (motion target, or camera
  motion from depth where a pass wrote none), cubic history filter, clamp in YCoCg,
  blend by accumulated weight. `taa: false` is a plain bilinear upscale.
  `frameHooks` (`jitter`, `internalScale`, `gpuSample`) is what the frame loop calls;
  the shape was agreed with the `render-hifi-integration` author on the swarm board and
  is recorded in `docs/shaders/08-temporal-resolve.md`.
- `reproject.ts`: TypeScript mirrors of the shader's maths, tested without a GPU.
- `test-scene.ts`, `harness.ts`, `workbench.ts`: a ray-traced high-contrast test scene
  (checker floor, thin bright lines, zone plate, 2.4 cm poles, a lamp, the star disc, a
  ball that moves by itself) that writes colour, depth and motion as the real frame
  will, a harness that stands in for the frame loop, and the workbench with a split
  view against a plain upscale and against a 36-sample reference.
- `docs/decisions/2026-12-08-temporal-resolve-choices.md` (proposed) and
  `docs/shaders/08-temporal-resolve.md`.

## What I learned

- **The first dynamic resolution controller oscillated.** With one GPU sample per four
  frames a 30-frame window holds about six samples, and a 75th percentile of six is the
  second highest: two long frames in a window were enough to step down, after which it
  stepped back up. The test caught it (a step down then up on a steady load at 70% of
  budget). Fixed by asking for most of the samples to be over budget before stepping
  down, and nearly all to be under before stepping up.
- **Blending after `c / (1 + c)` darkened fine black-and-white detail by a third** and
  made the result depend on the scene's absolute brightness. Error against the
  reference on a still camera was 0.042; with exposure applied first and a tone map that
  is linear to about display white it is 0.016 (plain upscale: 0.048).
- **Sharpening the new sample did nothing measurable** on this scene: the result has to
  stay inside the neighbourhood's range, and on high-contrast detail the sample is
  already at one end of it. The blur that needs countering comes from reading the
  history between texels while moving, so sharpness now deepens the history filter's
  lobes instead.
- **My first shimmer measure was wrong.** I measured how much the error against the
  reference changed from frame to frame. For a moving camera a slightly soft but
  perfectly stable image scores badly on that, because its error pattern moves with the
  scene. The tests now compare how much the image changes per frame with how much the
  reference does: 1 is ideal, above 1 is shimmer.
- **The test scene needed a limit on its detail.** A checker to the horizon has detail
  finer than any reference can resolve, so the "reference" was noise there. Patterns
  now fade to their mean below an eighth of an output pixel, as a mip-mapped texture
  would.
- In motion at 60% internal resolution the history outstayed its welcome, because the
  blend weight followed how close this frame's sample fell to the pixel and most fall
  far. A moving pixel now takes at least `1 / historyFramesMoving` of every frame.

## Measurements

Image quality, from `pass.browser.test.ts` on Apple Metal 3 (headless Chromium), 256 x
144 output, against a reference of 144 samples per pixel. Error is the mean absolute
difference in display luma (0..1). These are image measurements, not timings.

| Case | Internal | Resolved | Plain upscale |
| --- | --- | --- | --- |
| Still camera, error | 100% | 0.016 | 0.048 |
| Still camera, error | 60% | 0.024 | 0.049 |
| Still camera, frame-to-frame change | 100% | 0.0022 | 0 (no jitter) |
| Walking, error | 100% | 0.028 | 0.048 |
| Walking, error | 60% | 0.037 | 0.049 |
| Walking, change relative to the reference | 100% | 0.93x | 1.24x |
| Walking, change relative to the reference | 60% | 0.84x | 1.19x |
| Turning 1 px per frame, change relative to the reference | 100% | 1.17x | 1.66x |

These rows are from the tuning sweep before the last two shader changes were measured
again together; the numbers the committed tests print are the ones to trust and will
replace this table.

TypeScript mirrors: reprojection of a static scene under camera rotation, 5760 points
with float32 matrices, worst error 8.4e-5 px (limit 0.01 px). Dynamic resolution: 1230
steady noisy loads (12% noise, 2.5x spikes) with no change of direction.

GPU time and the walk capture: not yet run. See "Left unfinished".

## Left unfinished

- **Real GPU numbers.** `pnpm bench --gpu-check render-taa` (resolve pass time at 1080p
  and 1440p, the 10 s walk capture, the resolution trace) has not been run yet; the Mac
  GPU was held by other checks. The script exists and is untested end to end.
- **In the game.** Needs #152. Then: look at it on the preview behind `?flags=taa`,
  capture the walk on `ref-first-light`, and decide whether the flag comes off.
- I have not looked at the workbench picture yet, only at numbers.
