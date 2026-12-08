# 2026-12-08 — Reference views for judging the look (`#153`, `bench-reference-views`)

- **Agent:** `[antigravity hydrogen-l-tf-high]`
- **Task:** `#153` (`docs/tasks/bench-reference-views.md`)

## What was built

1. **Four fixed reference view scenes** under `tools/bench/scenes/` (strictly matching `docs/design/33-visual-target.md`):
   - `ref-first-light.ts` (`/r/amber-hollow/basne-gen/158.72,457.728?class=tuned&t=0.268&look=0,9`): rolling green hills illuminated by the low rising star behind the camera, coastline on the right, and the arch rising out of the morning haze.
   - `ref-into-the-star.ts` (`/r/amber-hollow/basne-gen/158.72,457.728?class=tuned&t=0.268&look=180,6`): the exact same place turned round toward `-s`, backlit hills and the low star glowing above the horizon.
   - `ref-long-dusk.ts` (`/r/amber-hollow/basne-gen/158.72,457.728?class=tuned&t=0.762&look=180,18`): ground in dusk shadow after sunset while looking up the sunlit arch against the twilight sky.
   - `ref-from-the-ridge.ts` (`/r/amber-hollow/basne-gen/158.72,457.728?class=tuned&t=0.38&alt=1000&look=10,-7`): 1 km above the `amber-hollow` coastal peninsula looking out over green ridges, sandy shores, and islands fading into atmospheric haze.

2. **Zero-dependency visual comparison harness (`tools/bench/visual/`):**
   - `png.ts`: pure Node (`node:zlib`) 8-bit PNG decoder/encoder and per-pixel RGBA diff comparison (`compareRgba`, default tolerance `channelThreshold: 16`, `maxDiffRatio: 0.025`).
   - `report.ts`: self-contained side-by-side HTML comparison generator (`Before (Baseline)` | `After (Current)` | `Pixel Diff`) with diff %, mean/max channel deltas, capture timings, and WebGPU adapter info.
   - `runner.ts` & `cli.ts`: `runVisualSuite` + runnable CLI `node tools/bench/visual/cli.ts` (`--software` 320x180 low-quality headless / `--hardware` 1920x1080 high-quality silent headless Metal on macOS, `--update` to intentionally regenerate baselines).
   - `visual.test.ts`: unit tests (PNG round-trip, diff visualization, HTML escaping, CLI arg parsing, headless macOS hardware safety) plus end-to-end low-resolution baseline tolerance verification in CI.

3. **Committed baselines (both software low-res and real Apple Metal 3 full-res):**
   - `tools/bench/visual/baselines/software/ref-*.png` (320x180, `low`)
   - `tools/bench/visual/baselines/hardware/ref-*.png` (1920x1080, `high`, `apple · metal-3`)

## Measurements

- **Hardware capture (`apple · metal-3`, 1920x1080, `high`, headless Chromium on macOS):**
  - `ref-first-light`: 3,460 ms
  - `ref-into-the-star`: 3,449 ms
  - `ref-long-dusk`: 3,252 ms
  - `ref-from-the-ridge`: 3,430 ms
- **Low-res capture (320x180, `low`):** ~1.4–1.5 s per view (`pnpm test tool-bench` full visual suite: 6.3 s total).

## Follow-up note

- `#306` remains open to wire `pnpm bench --visual` in `tools/bench/src/{args,cli,index}.ts` and add `tools/bench/gpu-checks/bench-reference-views.ts` once `#153` merges cleanly.
- Updated `runVisualSuite` (`skipIfNoWebGpu?: boolean`, default `false` so CLI runs still fail loudly) and `visual.test.ts` to skip the live Chromium capture test via `t.skip()` with a warning when a headless runner exposes no WebGPU adapter (matching `apps/web/src/skeleton/skeleton.browser.test.ts:49` and `packages/render/src/**/*.browser.test.ts`; tracked for GitHub `ubuntu-latest` runners in `#333`), while unconditionally verifying all 8 committed PNG baselines (`320x180` software and `1920x1080` hardware) decode cleanly.
- Verified with `[antigravity gemini-pro-next]` after switching models.
- Round-1 Copilot & CI fixes (`PR #329`):
  - Upgraded the opt-in probe to `canPresentWebGpu`, executing `requestAdapter`, `requestDevice`, and a 4x4 `OffscreenCanvas` clear-pass submit (`onSubmittedWorkDone` + `device.lost` check) inside a Web Worker (matching `packages/render/src/frame/testing.ts:106`), because GitHub `ubuntu-latest` exposes a main-thread device that fails on canvas present (`run 48051017981`, `#333`).
  - Moved `chromium.launch(...)` inside the `try { ... } finally { await browser?.close(); await server.close(); }` block in `tools/bench/visual/runner.ts` so launch errors never leak the Vite server.
  - Anchored all four `ref-*.ts` addresses and absolute keyframes to the resolved spawn `{ ts0: 34_089_392, s: 0, u: -2_688_000 }` (`h = 46.28` m for ground views, `h = 1000` m for `ref-from-the-ridge`) so `pnpm bench` and visual captures target the exact same location.
  - Guarded `--software --update` against silently writing hardware-rendered PNGs into `baselines/software/` unless `--allow-hardware-baseline` is explicitly set, and added `tools/bench/visual/baselines/manifest.json` recording adapter provenance (`apple · metal-3`, `isSoftwareAdapter: false` until `#333` enables Linux software Vulkan baselines).
