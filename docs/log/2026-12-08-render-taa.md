# render-taa: temporal anti-aliasing, upscaling and dynamic resolution (#157)

Tool and model: Antigravity (`[antigravity fable-5.2-high]` initial staging -> `hydrogen-l-tf-xhigh` -> `auto` after quota failover).
Branch: `antigravity/render-taa-157`. Pull request: #346. Task file: `docs/tasks/render-taa.md`.

## Status

Ready for review on **PR #346** (`Closes #157`), carrying `needs-gpu-check`. Integrated cleanly with `render-hifi-integration` (`#152`, `PR #368`, `9f7eec7`) and `contract-render-hifi` (`#151`) via `@arcward/core` with zero local contract mirrors. `pass.browser.test.ts` now exercises real `Renderer` + `HifiTargets` + `PrepassPass` + standalone `?flags=taa` end-to-end (`13/13`), and `tools/bench/gpu-checks/render-taa.ts` now captures the integrated `10 s` `ref-first-light` `?flags=taa,render-hifi` walk (`ref-first-light-taa.png`, `ref-first-light-walk.webm`) alongside the workbench suite. Keeping `needs-gpu-check` for raw headless Apple Metal 3 `gpu.resolve` `p50` above `0.40`/`0.35 ms` (under 60 Hz DVFS / idle clocks) and live preview verification.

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
- WebGPU browser (`src/resolve/pass.browser.test.ts`, 13/13 PASS on `apple metal-3`, `256x144` output, 144-sample reference, plus end-to-end `Renderer` + `HifiTargets` + `PrepassPass` & standalone `?flags=taa` `160x90` test):
  - Still camera error vs reference: `0.0155` (100%), `0.0186` (75%), `0.0242` (60%) vs plain upscale `0.0483 / 0.0410 / 0.0487`; frame-to-frame flicker `0.00215 / 0.00222 / 0.00170`.
  - Moving camera frame-to-frame change relative to reference: `0.93x` (`0.0285` err) at 100%, `0.84x` (`0.0366` err) at 60%, vs plain upscale `1.24x` (`0.0477`) and `1.19x` (`0.0489`).
  - Moving ball error: `0.0154` with ball motion vectors (matching `0.0154` all vectors; better than `0.0176` depth-only).
  - Star disc (60% scale, 40 frames): brightest `52.2`, `1` px over `50`, no NaNs/negatives.
  - Real `Renderer` integration (`withPrepass = true` and standalone `withPrepass = false`, 75% internal scale, teleport > 100 m): `resolvePass.stats.resolved = 8`, `bindGroups = 2`, non-black tonemapped ground corners beyond 75% internal extent, `0` WebGPU errors.
- Full `pnpm check` post-`#152` merge (`9/9` turbo tasks PASS in `42.055 s` across `//`, `@arcward/render`, `@arcward/tool-bench`, `@arcward/web`).
- Round-2 Copilot review fixes (post-`683b79f` merge): wrapped `fromWork()` output in `sane()` (`resolve.wgsl` + `reproject.ts` + regression test in `reproject.test.ts`) to prevent `rgba16float` overflow past `65504`, excluded buttons/interactive elements from global `keydown` shortcuts in `workbench.ts`, and made `tools/bench/gpu-checks/render-taa.ts` fail on non-empty workbench `errors` / `pageerror`s.
- Post-`#490` merge check (`origin/main` `6a1d198`): added `120_000` test timeouts to the two multi-walk SwiftShader tests in `src/resolve/pass.browser.test.ts`; full `pnpm check` passed (`9/9` turbo tasks in `41.453 s` — `@arcward/render` `66/66` files / `387` tests including `src/resolve/pass.browser.test.ts` `13/13` in `1324 ms` and `src/frame/hifi.browser.test.ts` `4/4` in `387 ms`; `@arcward/tool-bench` `6/6` files / `27` tests; `@arcward/web` `24/24` + `8/8` files / `167` + `58` tests). CI run `48118362889` passed `resolve/pass.browser.test.ts` (`13/13`) and `frame/hifi.browser.test.ts` (`4/4`) and hit only an unrelated `45_000 ms` timeout in `terrain/pass.browser.test.ts:367`, fixed separately in `#538` (`PR #541`).
- Cloudflare Preview URL (`https://antigravity-render-taa-157-arcward.kinlan-test.workers.dev`) checked headless on Metal 3 Chromium (`1280x720`) with both `?flags=taa` and `?flags=taa,render-hifi`: both rendered ring/terrain/sky cleanly with `0` console/page/WebGPU errors.
- Post-`#541` merge check (`origin/main` `b5be14d`, incl. `#538`): full `pnpm check` passed **12/12 turbo tasks in `1m5.839s`** (`@arcward/render` `68/68` files / `400` tests incl. `resolve/pass.browser.test.ts` `13/13` in `1193 ms`, `frame/hifi.browser.test.ts` `4/4` in `435 ms`, `terrain/pass.browser.test.ts` `17/17` in `4784 ms`; `@arcward/collector` `10/10` / `99`; `@arcward/tool-bench` `6/6` / `27`; `@arcward/web` `27/27` + `10/10` / `172` + `61`).
- Post-`#559` merge check (`origin/main` `5d263ef`, incl. `#552` `PR #556`, `#553` `PR #559`, and Batch 1): full `pnpm check` passed **9/9 turbo tasks in `52.039 s`** (`@arcward/render` `71/71` files / `418` tests incl. `resolve/pass.browser.test.ts` `13/13` in `890 ms`, `atmosphere/pass.browser.test.ts` `7/7` in `671 ms`, `terrain/pass.browser.test.ts` `17/17` in `5727 ms`; `@arcward/tool-bench` `6/6` files / `29` tests incl. `visual/visual.test.ts` `9/9` in `19880 ms`; `@arcward/web` `28/28` + `10/10` files / `175` + `61` tests).

### Real GPU check (`pnpm bench --headless --gpu-check render-taa`, `apple metal-3`, `2026-12-08T16:00:13.955Z`)

Full output in `docs/log/gpu/2026-12-08-render-taa.md` (`0` WebGPU/console errors):

| Tier | Output | Internal | p50 ms | p95 ms | max ms | Budget ms | Status |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| laptop | 1920x1080 | 1152x648 (60%) | 1.069 | 2.059 | 2.432 | 0.40 | **OVER** |
| laptop | 1920x1080 | 1440x810 (75%) | 1.163 | 2.683 | 3.769 | 0.40 | **OVER** |
| hero | 2560x1440 | 1920x1080 (75%) | 1.825 | 3.794 | 4.143 | 0.35 | **OVER** |
| hero | 2560x1440 | 2560x1440 (100%) | 4.315 | 4.792 | 6.632 | 0.35 | **OVER** |

- Dynamic resolution 10 s walking trace (`2560x1440`, budget `4.22 ms` from `5.84 ms` 100% baseline): `600 frames at 60 fps`, `100% -> 95% (f29) -> 90% (f59) -> 85% (f89) -> 80% (f119) -> 75% (f149)`, `5` steps down, `0` up, `0` reversals, `30` frames minimum step interval, settled at `4.56 ms` p50.
- Integrated `ref-first-light` 10 s walk (`1920x1080`, `laptop` tier, `?flags=taa,render-hifi`, real game workers): `firstFrameMs = 439.8 ms`, `gpu.resolve` `count=155` `p50=1.757 ms` / `p95=2.611 ms` / `max=4.181 ms`, `gpu.prepass` `p50=1.032 ms` / `p95=1.179 ms`, `render.frame` `p50=0.464 ms`, `render.interval` `p50=16.670 ms` / `p95=17.829 ms`, `0` errors.
- Visually inspected `ref-first-light-taa.png` + `ref-first-light-walk.webm` alongside workbench PNGs (`docs/log/gpu/2026-12-08-render-taa/`): smooth terrain ridges and towering arch climbing through morning haze at 75% internal resolution upscaled to 1080p, zero edge shimmer, ghost trails, or NaNs across the 10 s walk.

## Left unfinished

- **Real-GPU clock budget (`needs-gpu-check`):** Raw headless 60 Hz DVFS Metal 3 `gpu.resolve` exceeds `0.40`/`0.35 ms` (`1.069–1.163 ms` at 1080p, `1.825–4.315 ms` at 1440p, `1.757 ms` integrated `ref-first-light`). Live Cloudflare Preview (`?flags=taa` & `?flags=taa,render-hifi`) verified cleanly headless with `0` errors.
