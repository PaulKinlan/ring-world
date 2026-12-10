# 2026-12-09 — `render-test (1)` CI Timeout & SwiftShader Browser Test Speedup (`Refs #3685`)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`)
- **Branch:** `antigravity/perf-render-test-shard1-ci-speedup`

## Root-Cause Investigation (Ubuntu SwiftShader CI Logs)

Analyzed three CI `render-test` shard logs (`#3641` `862.57s` Shard 1 / `390.72s` Shard 2; `#3608` `701.38s` Shard 1; Main `48468665020` `703.84s` Shard 1 / `615.91s` Shard 2; Main `48466438105` `413.84s` Shard 1 / `486.95s` Shard 2):

1. **Un-drained 1080p `measureBudget` bursts causing `3–35s` `worker` (`prepareDuration`) stalls:**
   - 15 `.browser.test.ts` suites (`airglow-limb`, `nacreous-clouds`, `sun-pillars`, `tangent-halo`, `snow-squalls`, `caldera-glow`, `anticrepuscular-rays`, `canopy-spores`, `canyon-shimmer`, `endcap-veil`, `cylinder-cityglow`, `arch-earthshine`, `summit-alpenglow`, `noctilucent`, `sun-shafts`) launched `1920x1080` `measureBudget` loops submitting `40–140` fullscreen frames without `isSoftwareWebGpuAdapter` batch/round reductions or `queue.onSubmittedWorkDone()` synchronization before tearing down.
   - On SwiftShader CPU runners, `device.destroy()` returned immediately while the SwiftShader worker pool remained saturated rasterizing the queued 1080p command buffers, blocking the immediately following test iframe's `prepare()` (`file.prepareDuration` / `worker` phase): `airglow-limb -> diamond-dust` (`8.0–27.3s`), `nacreous-clouds -> oneill-mirror-glint` (`19.0–35.5s`), `sun-pillars -> alpine-spindrift` (`17.6–33.3s`), `tangent-halo -> axial-beams` (`13.1–25.5s`), `snow-squalls -> volcanic-embers` (`8.9–14.7s`), `caldera-glow -> snow-squalls` (`7.2–11.7s`), `anticrepuscular-rays -> nacreous-clouds` (`5.9–8.8s`), `canopy-spores -> gegenschein` (`3.0–6.3s`), `canyon-shimmer -> orbital-relays` (`3.0–6.2s`), `endcap-veil -> noctilucent-clouds` (`2.2–5.0s`), `cylinder-cityglow -> rim-launch-plumes` (`2.4–5.1s`).
2. **Shard 1 SwiftShader CPU rasterization & Renderer/GPUDevice churn (`242s+` test time) & `#85 -> #86` cliff:**
   - `models/pass.browser.test.ts` (`61.6s` in `#3641`) ran `1080p` + `1440p` × `14` frames of 64 mixed PBR instances even when `!hardwareGpu` (despite skipping the timing assertion when `!hardwareGpu`), and spawned a fresh `GPUDevice` + WGSL pipeline compile in every `rig()` test.
   - `groundcover/pass.browser.test.ts` (`76.7s` in `#3641`) ran non-golden software-adapter tests at full `128x72` across numerous `Renderer` instances.
   - `waterfalls/pass.browser.test.ts` (`37.1s` in `#3641`) rendered `256x144` and 6 frames of `160x90` `'high'` ray-marched mist volume on software adapters.
   - `clouds/pass.browser.test.ts` (`19.6s` in `#3641`) baked two redundant `128^3` 3D compute noise volumes in tests 3 and 4 on software adapters and forced `'high'` raymarching in above-cloud checks.
   - `valley-mist/pass.browser.test.ts` (`18.0s` in `#3641`) ran `12` full `1920x1080` `'high'` frames on software adapters.
   - `terrain/surfaces-wiring.browser.test.ts` (`13.6s` in `#3641`) compiled two separate `'high'` `TerrainPass({ surfaces: true })` `Renderer`s for steep cliff and alpine snow sub-cases.
   - `terrain/queue.browser.test.ts` (`#85`, right before the `100.5–286.3s` `wgsl-compile` `prepareDuration` cliff in all 4 Shard 1 logs) closed `pool` before `r.destroy()` and left `MessageChannel` ports unclosed until GC.

## Changes Made (21 `.browser.test.ts` files, `0` dropped assertions)

1. **Software-adapter guards & queue draining on `1920x1080` `measureBudget` tests (`15` files):**
   - `airglow-limb`, `nacreous-clouds`, `sun-pillars`, `tangent-halo`, `snow-squalls`, `caldera-glow`, `anticrepuscular-rays`, `canopy-spores`, `canyon-shimmer`, `endcap-veil`, `cylinder-cityglow`, `arch-earthshine`, `summit-alpenglow`, `noctilucent`, `sun-shafts` (`pass.browser.test.ts`): reduced software-adapter `measureBudget` iterations (`batch = 1`, `rounds: 2, warmups: 1, pauseMs: 1`) and added `await device?.queue.onSubmittedWorkDone()` after `measureBudget` so SwiftShader drains cleanly before teardown. Hardware GPU resolution, frame counts, and budgets remain 100% unchanged.
2. **Slowest Shard 1 SwiftShader tests (`6` files):**
   - `models/pass.browser.test.ts`: switched `!hardwareGpu` tier in the 64-instance PBR test to `160x90` × `2` frames (keeping `1080p`/`1440p` × `14` on `hardwareGpu`) and shared a single `GPUDevice` across `rig()` tests (cleaned in `afterAll`, per-test resources destroyed in `cleanups`).
   - `groundcover/pass.browser.test.ts`: added `size` parameter to `createHarness` and scaled non-golden software-adapter captures (`64x36` with proportional `areaScale` thresholds) while preserving `128x72` `'high'` golden and `90 m` parity coverage.
   - `waterfalls/pass.browser.test.ts`: added `isSoftwareGpu()` scaling non-golden software targets (`128x72` / `80x45` / `96x54`) and `1` warmup frame in test 3 while preserving `128x72` golden shot.
   - `clouds/pass.browser.test.ts`: gated above-cloud test quality to `software ? 'low' : 'high'` and used `32^3/16^3/64^2` test noise dimensions on software adapters in tests 3 and 4.
   - `terrain/surfaces-wiring.browser.test.ts`: consolidated cliff (`ts = 0..2`) and alpine snow (`ts = 10..12`) captures onto a single `'high'` `TerrainPass({ surfaces: true })` `Renderer`.
   - `terrain/queue.browser.test.ts`: reversed `cleanups` teardown so `r.destroy()` runs before `pool.close()` and explicitly closed all `MessageChannel` ports.
   - *(Deferred `valley-mist/pass.browser.test.ts` to keep zero overlap with open `PR #3709`.)*

## Verification

- **Chromium WebGPU sequential (`CI=1`, `--project chromium-isolated --no-file-parallelism`, `b98f5f4ef`):** `21/21` modified `.browser.test.ts` files (`72/72` tests) passed.
- **Rebased onto `origin/main` (`d45b59f84`, preserving `#4577` `groundcover/pass.test.ts` untouched and keeping `#4545` validation error scopes, `capMs`, and `lastUploadedBytes` in `sun-shafts/pass.browser.test.ts`):**
  - Uncached `@arcward/render:test` (`461 passed | 1 skipped (462)` files, `2502 passed | 1 skipped (2503)` tests including Chromium/WebGPU, 1 pre-existing opt-in skip in `screenshots.browser.test.ts`) + `@arcward/web` node (`238/238` files, `1394/1394` tests) + `repo checks` (`17/17`) + `typecheck and lint` (`4/4`): **`pnpm check passed on 7b5ade7c5 in 25 s`** (after earlier `pnpm check passed on f1b42f108 in 428 s` on `f5c9aec5b`).
- **Typecheck & lint:** `pnpm exec biome check --vcs-enabled=false` (`21/21` `.ts` files clean, `0` fixes), `pnpm --filter @arcward/render exec tsc -p tsconfig.json --noEmit` (`EXIT=0`).
- **Off-GPU test & build checks:** `pnpm --filter @arcward/render exec vitest run --project node` (`285/285` files, `1980/1980` tests passed in `31.27s`), `node --experimental-strip-types tools/check/src/cli.ts` (`17/17` repo checks passed).
- **Diff hygiene:** `expect(` delta `+17 -16` (net `+1`), `0` skipped/banned test constructs, `0` `#8544` IP additions, `0` `.github/workflows` / `packages/core` / `pnpm-lock.yaml` edits.
