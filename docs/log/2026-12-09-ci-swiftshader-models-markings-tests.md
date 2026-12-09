# 2026-12-09 — `perf(render/test)`: Adopt `isSoftwareWebGpuAdapter` & `tierForAdapter` in `models`, `world-markings` & `building` Browser Tests (`#2063`)

- **Agent:** `[antigravity gemini-flash-next]` (`@render-trees`)
- **Branch:** `antigravity/perf-render-ci-models-markings-tests`
- **Issue:** `#2063` (`Refs #2046, #2047`)

## Summary

Adopted `isSoftwareWebGpuAdapter` and `tierForAdapter` (`packages/render/src/testing/software-adapter.ts`, `#1519`) across `packages/render/src/{models,world-markings,building}/pass.browser.test.ts` so Linux SwiftShader CI runs dramatically smaller render targets and fewer frames/submits while real hardware GPUs (Apple Metal 3) keep 100% full resolutions, frame counts, warmups, and assertions unchanged. Zero edits outside the owned test files and this log (`0` `performance.now()` additions).

## Changes

- **`packages/render/src/models/pass.browser.test.ts`**:
  - Imported `isSoftwareWebGpuAdapter` and added `software` to `rig()`.
  - Scaled `ModelPass CPU cost` `4096`-instance cube submits on software adapters from `5 + 21` (`26`) down to `2 + 5` (`7`, `3.71x` fewer submits) while keeping `n=4096` and the `< 30` median guard; kept `5 + 21` on hardware.
- **`packages/render/src/world-markings/pass.browser.test.ts`**:
  - Imported `isSoftwareWebGpuAdapter` and `tierForAdapter`.
  - Scaled the `benchRes` benchmark (`L482-791`) on software adapters from `RUNS=20`, `1280x720`/`1920x1080` (`921,600` / `2,073,600` px) + `2` extra DVFS warmups down to `RUNS=4`, `warmupSkip=1`, `320x180`/`640x360` (`57,600` / `230,400` px — `16x` / `9x` fewer px), `0` DVFS warmups while keeping all assertions, `hifi` + `m1`, and empty + `64` decals; kept hardware parameters unchanged.
- **`packages/render/src/building/pass.browser.test.ts`**:
  - Imported `tierForAdapter`.
  - Scaled the `gpu.building` loop via `tierForAdapter(adapter)` from `24` frames @ `1920x1080`/`2560x1440` to `4` frames @ `320x180`/`640x360` with `warmupSkip=1` on software (`216x` / `96x` fewer pixel-frames, keeping `count: 512/1024`); kept `24` frames @ `1080p`/`1440p` on hardware.

## Verification & Measurements

- **Real Hardware GPU (`pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/models/pass.browser.test.ts src/world-markings/pass.browser.test.ts src/building/pass.browser.test.ts`) — Apple Metal 3 (`--headless`):**
  - **Result:** `Test Files 3 passed (3)`, `Tests 14 passed (14)`, `Duration 2.48s`
  - `src/models/pass.browser.test.ts` (`9` tests, `119ms`): `191 px of 4096 covered`; `4096 instances, median 0.250 ms, worst 0.380 ms; entries 4096, visible 798`
  - `src/world-markings/pass.browser.test.ts` (`2` tests, `704ms`): `adapter=hardware ts=true atlas=1.26ms | empty(1920x1080)=0.009ms | 1280x720(hifi,64): p50=0.054ms p95=0.245ms | 1920x1080(hifi,64): p50=0.086ms p95=0.088ms | 1280x720(m1,64): p50=0.060ms p95=0.253ms | 1920x1080(m1,64): p50=0.084ms p95=0.260ms`
  - `src/building/pass.browser.test.ts` (`3` tests, `754ms`): `512 parts render.frame CPU: 0.2700 ms normalised=0.2700 ms (factor=1.00, drawn=512, calls=5)`; `gpu.building laptop (1920x1080, drawn=512, calls=5): p50=0.0337 ms p95=0.3415 ms (n=16)`; `gpu.building hero (2560x1440, drawn=1024, calls=5): p50=0.0730 ms p95=0.3581 ms (n=16)`
- **Off-GPU Checks (`node`, lint, typecheck, repo checks, web build):**
  - `pnpm biome check packages/render/src/models/pass.browser.test.ts packages/render/src/world-markings/pass.browser.test.ts packages/render/src/building/pass.browser.test.ts docs/log/2026-12-09-ci-swiftshader-models-markings-tests.md`: PASS
  - `pnpm turbo run typecheck lint --affected`: PASS (`4/4`)
  - `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
  - `pnpm --filter @arcward/render exec vitest run --project node`: PASS (`126/126` files, `829/829` tests, including `software-adapter.test.ts`)
  - `pnpm --filter @arcward/web build`: PASS
