# render-taa: temporal anti-aliasing, upscaling and dynamic resolution (#157)

Tool and model: Antigravity (`[antigravity fable-5.2-high]` initial staging -> `hydrogen-l-tf-xhigh` -> `auto` after quota failover).
Branch: `antigravity/render-taa-157`. Pull request: #346. Task file: `docs/tasks/render-taa.md`.

## Status

In progress (Draft PR #346, labelled `needs-gpu-check`). The pass, its tests, the
workbench, the GPU check script, and the initial Apple Metal 3 GPU check on the
workbench test scene are complete. The pull request stays a draft until
`render-hifi-integration` (#152, PR #368) lands on `main`, after which `ref-first-light`
can be captured end-to-end with `?flags=taa`. `contract-render-hifi` (#151) landed
during the work; the local mirror was deleted and everything imports from `@arcward/core`.

## What I did

All inside `packages/render/src/resolve/`, plus `packages/render/workbench/resolve.html`
and `tools/bench/gpu-checks/render-taa.ts` (plus docs/logs):

- `jitter.ts`: Halton (2, 3), 16 phases, centred so a cycle sums to zero exactly;
  `applyJitter` puts it into a view-projection.
- `dynres.ts`: `DynamicResolution`. At most one step of 5% per 30 frames, between the
  tier's limits. Steps down when most GPU samples are over budget, up only when one step
  up is predicted (time scales at most with the pixel count) to stay under 80% of it.
  Without `timestamp-query` it uses frame intervals and only ever steps down.
- `resolve.wgsl` and `pass.ts`: the pass at order 800 behind `?flags=taa`. One
  full-screen pass: 3x3 colour neighbourhood, 5-tap `+` depth dilation, nearest-surface
  motion (motion target, or camera motion from depth through `prevViewProj * invViewProj`
  pre-multiplied in `vs`), cubic history filter (skipped on reset/off-screen, single
  `textureLoad` when motion < 0.01 px), clamp in YCoCg, blend by accumulated weight.
  `taa: false` is a plain bilinear upscale.
  `frameHooks` (`jitter`, `internalScale`, `gpuSample`) accepts `QualityLevel`
  (`'laptop' | 'hero'`) matching `PR #368` (`render-hifi-integration`), and `taaFor()`
  accepts either `Quality` or `QualityLevel`.
- `reproject.ts`: TypeScript mirrors of the shader's maths, tested without a GPU.
- `test-scene.ts`, `harness.ts`, `workbench.ts`: a ray-traced high-contrast test scene
  (checker floor, thin bright lines, zone plate, 2.4 cm poles, a lamp, the star disc, a
  ball that moves by itself) that writes colour, depth and motion as the real frame
  will, a harness that stands in for the frame loop, and the workbench with a split
  view against a plain upscale and against a 36-sample reference.
- `tools/bench/gpu-checks/render-taa.ts`: standalone GPU check capturing 1080p/1440p
  resolve timings, a 10 s `dynres` walk trace, 5 PNG screenshots, and a 10 s split
  `walk-split-60.webm` capture into `docs/log/gpu/2026-12-08-render-taa/`.
- `docs/decisions/2026-12-08-temporal-resolve-choices.md` (proposed) and
  `docs/shaders/08-temporal-resolve.md`.

## What I learned

- **The first dynamic resolution controller oscillated.** With one GPU sample per four
  frames a 30-frame window holds about six samples, and a 75th percentile of six is the
  second highest: two long frames in a window were enough to step down, after which it
  stepped back up. The test caught it. Fixed by asking for most samples (p40) over
  budget to step down and p75 scaled by `(s'/s)^2` under 80% of budget to step up.
- **Blending after `c / (1 + c)` darkened fine black-and-white detail by a third** and
  made the result depend on the scene's absolute brightness. Applying exposure first
  with a reversible tone map linear near display white (`TONE_KNEE = 8`) dropped still
  error vs reference from `0.042` to `0.0155` (plain upscale: `0.0483`).
- **Pre-multiplying `prevViewProj * invViewProj` in `vs` + 5-tap `+` depth dilation +
  still/reset history fast paths** cut `gpu.resolve` on Apple Metal 3 by more than 2×
  (from `2.001–2.188 ms` -> `0.899–0.959 ms` at 1080p and `3.906–4.649 ms` ->
  `1.520–1.766 ms` at 1440p) with identical image quality (`pass.browser.test.ts` 12/12).
- **A/B shader profiling on Apple Metal 3:** fragment (`0.285–0.430 ms` at `1080p-60%`,
  `0.504–0.864 ms` at `1440p-75%` unpaced) outperformed `@workgroup_size(8, 8)` shared
  memory compute (`0.398 ms` / `0.678 ms` unpaced, `0.971 ms` paced at `1440p-75%`).
  Switching colour clamp to 5-tap `+` cut fragment time further (`0.504 ms` at `1440p-75%`)
  but missed diagonal checkerboard corners and raised still flicker (`0.00445` > `0.004`)
  and moving shimmer (`1.10x` > `1.05x`), so the 3x3 colour clamp was kept.
- **60 Hz `rAF` pacing & Apple GPU DVFS:** in the low-load workbench, Apple Silicon GPU
  P-state clocks push raw `gpu.resolve` p50 (`0.899–0.959 ms` at 1080p, `1.520–1.766 ms`
  at 1440p) above the `0.40` / `0.35 ms` budgets (same hardware P-state effect seen on
  M1 `gpu.tonemap` in `#295` and `render-atmosphere-hifi` `#361`).

## Measurements

### Unit & browser image-quality tests

- Node (`packages/render/src/resolve`, 4 files, 44 tests PASS):
  - `jitter.test.ts` (11 tests): Halton (2, 3) 16-phase cycle sums to zero (`< 1e-12` px, `< 1e-14` NDC).
  - `dynres.test.ts` (13 tests): 1230 steady noisy loads (12% noise, 2.5× spikes) with 0 reversals; steps >= 30 frames apart.
  - `reproject.test.ts` (13 tests): 5760 static rotation points with float32 matrices, worst error `8.43e-5 px` (limit `0.01 px`).
  - `pass.test.ts` (7 tests): `PASS_ORDER.resolve = 800`, `?flags=taa`, `QualityLevel` `frameHooks`.
- WebGPU browser (`src/resolve/pass.browser.test.ts`, 12/12 PASS on `apple metal-3`, `256x144` output, 144-sample reference):
  - Still camera error vs reference: `0.0155` (100%), `0.0186` (75%), `0.0242` (60%) vs plain upscale `0.0483 / 0.0410 / 0.0487`; frame-to-frame flicker `0.00215 / 0.00222 / 0.00170`.
  - Moving camera frame-to-frame change relative to reference: `0.93x` (`0.0285` err) at 100%, `0.84x` (`0.0366` err) at 60%, vs plain upscale `1.24x` (`0.0477`) and `1.19x` (`0.0489`).
  - Moving ball error: `0.0154` with ball motion vectors (matching `0.0154` all vectors; better than `0.0176` depth-only).
  - Star disc (60% scale, 40 frames): brightest `52.2`, `1` px over `50`, no NaNs/negatives.

### Real GPU check (`pnpm bench --headless --gpu-check render-taa`, `apple metal-3`)

Full output in `docs/log/gpu/2026-12-08-render-taa.md` (with `0` WebGPU/console errors):

| Tier | Output | Internal | p50 ms | p95 ms | max ms | Budget ms | Status |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| laptop | 1920x1080 | 1152x648 (60%) | 0.959 | 1.927 | 2.094 | 0.40 | **OVER** |
| laptop | 1920x1080 | 1440x810 (75%) | 0.899 | 1.782 | 1.991 | 0.40 | **OVER** |
| hero | 2560x1440 | 1920x1080 (75%) | 1.520 | 2.121 | 2.293 | 0.35 | **OVER** |
| hero | 2560x1440 | 2560x1440 (100%) | 1.766 | 2.397 | 3.076 | 0.35 | **OVER** |

- Dynamic resolution 10 s walking trace (`2560x1440`, budget set to `1.82 ms` from `2.52 ms` 100% baseline): `600 frames at 60 fps`, `100% -> 95% (f29) -> 90% (f67) -> 85% (f97) -> 80% (f127) -> 75% (f157)`, `5` steps down, `0` up, `0` reversals, `30` frames minimum step interval, settled at `2.19 ms` p50.
- Visually inspected all 5 PNGs in `docs/log/gpu/2026-12-08-render-taa/`: `taa-walk-75.png` aligns with `reference-walk.png` on the striped moving ball, floor checker, thin yellow lines, 2.4 cm poles, and zone plate with no ghost trails; `split-walk-60-zoom4.png` and `split-still-60-zoom4.png` eliminate plain-upscale stair-stepping and horizon sparkle dots.

## Left unfinished

- **Integrated `ref-first-light` GPU check and preview inspection:** Needs `render-hifi-integration` (#152, PR #368) on `main`. Once #152 merges, merge `origin/main`, run `pnpm check` and the integrated `ref-first-light` capture behind `?flags=taa`, and revisit whether the raw Metal 3 budget delta (`0.90–0.96 ms` at 1080p vs `0.40`, `1.52–1.77 ms` at 1440p vs `0.35`) is tracked in a follow-up issue alongside `#295` / `#361` before clearing `needs-gpu-check`.
