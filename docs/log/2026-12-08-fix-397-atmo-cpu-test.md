# 2026-12-08: `fix-397` — Stabilize `atmosphere/pass.browser.test.ts` 3-pass CPU timing check (`#397`)

- **Agent:** Antigravity (`[antigravity auto]`)
- **Issue:** `#397` (`found`, `size-S`, `bug`)
- **Branch:** `antigravity/fix-397-atmo-cpu-test` (from green `6b6a400`; `packages/render/src/atmosphere/` unchanged on newer `origin/main`)

## Root Cause

`packages/render/src/atmosphere/pass.browser.test.ts:679-688` ran a single warmup frame (without awaiting `queue.onSubmittedWorkDone()` after tile preloading), timed the outer 10-frame arithmetic **mean** of the full three-pass `renderer.frame()` (`SkyPass + TerrainPass + AtmospherePass`), and failed against a hardcoded `< 15 ms` ceiling. Under parallel SwiftShader CI execution on PR `#303` (`run 48078346854`), `meanCpuMs` jumped from `2.099 ms` (`run 48061094766`) to `16.314 ms` across the `50.8 s` test file run, even though `packages/render/src/atmosphere/**`, `sky/**`, `terrain/**`, and `frame/**` were untouched.

## Change

- Strictly touched `packages/render/src/atmosphere/pass.browser.test.ts`:
  - Increased JIT warmup from 1 to 3 frames and awaited `renderer.device?.queue.onSubmittedWorkDone()` before and after the timed loop (matching `packages/render/src/terrain/pass.browser.test.ts:379,391`).
  - Recorded per-frame wall-clock durations across `11` frames, logged `median`, `mean`, and `max`, and asserted on `medianCpuMs` instead of arithmetic mean so a single scheduler/GC stall does not trigger a false failure.
  - Derived the `10x` CI ceiling from the shared contract `FRAME_BUDGET_MS.renderCpu * 10` (`30 ms`, matching `AGENTS.md` rule 9 for the full 3-pass render frame `SkyPass + TerrainPass + AtmospherePass`).

## Checks

- `pnpm exec biome check packages/render/src/atmosphere/pass.browser.test.ts`: PASS.
- `pnpm --filter @arcward/render typecheck`: PASS.
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/render exec vitest run src/atmosphere/pass.browser.test.ts`: deferred to Linux CI `PR checks/check` (skipped local Mac Chromium launch while the Mac GPU queue runs 1080p/1440p benchmarks).
