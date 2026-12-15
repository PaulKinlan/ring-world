# 2026-12-15 — Rate-limit `render.gpu_coalesced` obs emissions (`Closes #6333`)

- **Branch:** `antigravity/perf-6333-rate-limit-gpu-coalesced` (base: `origin/main` `cfe029180`)
- **Author:** `[antigravity render-post]`
- **Files owned:** `packages/render/src/frame/coalesce-telemetry.ts`, `packages/render/src/frame/coalesce-telemetry.test.ts`, `docs/log/2026-12-15-perf-6333-rate-limit-gpu-coalesced.md`

## Problem

Live production telemetry (`arcward.app/admin/api/summary?since=2h`) recorded `render.gpu_coalesced` emitting 99 out of 154 total `events` rows in a single 2-minute player session whenever camera panning oscillated optional passes (`inscriptions`, `groundcover`) across frustum culling boundaries, plus a 300-frame (~5 s) periodic refresh.

## Changes

- **`packages/render/src/frame/coalesce-telemetry.ts`:**
  - Exported `MIN_OBS_EMIT_INTERVAL_FRAMES = 600` (~10 s at 60 fps) and raised `PERIODIC_REFRESH_FRAMES` from `300` to `3600` (~60 s at 60 fps).
  - Kept `statsTarget.coalescedGpuPasses = groups` updated immediately on every topology signature transition so `RendererStats` and the perf HUD remain frame-accurate.
  - Emits `obs.event(COALESCED_GPU_PASSES_EVENT, { groups })` immediately on first non-empty boot (`prevSig === ''`) and on transitions to empty `{}` (`sig === ''`) so startup captures (`BenchCollector`) and teardown/disable assertions (`renderer.test.ts`) stay instantaneous.
  - Suppresses non-empty frustum-cull oscillation bursts inside `MIN_OBS_EMIT_INTERVAL_FRAMES`, tracking `#dirtyObs = sig !== #lastObsSignature` and flushing the latest settled topology once the cooldown elapses (or skipping the flush cleanly if topology reverted to `#lastObsSignature`).
  - `reset()` clears `#lastObsSignature`, `#lastObsFrame`, and `#dirtyObs` alongside `#lastSignature` and `#lastGroups`.
- **`packages/render/src/frame/coalesce-telemetry.test.ts`:** Added 5 unit tests covering immediate boot/empty `{}` emits and HUD stats updates, 600-frame cooldown suppression + trailing-edge flush, no-op reversion inside cooldown, immediate transition after cooldown, and `3600`-frame periodic refresh + `reset()`.

## Verification

- Stage 1 (`0` Chromium, `dcef77e78`):
  - `pnpm --filter @arcward/render exec vitest run --project node src/frame/coalesce-telemetry.test.ts src/frame/coalesce.test.ts src/frame/renderer.test.ts`: 3 files, 38 tests passed (539 ms).
  - `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`: passed in 37 s (7/7 tasks, `@arcward/web:test:node` 457/457 / 2741/2741, bundle-budget passed).
- Stage 2 (merged `origin/main@7932abd15`):
  - `env -u CI pnpm --filter @arcward/tool-bench test:browser`: `17/17` passed (`14.95s`, all 7 Apple Metal 3 reference views matched within tolerance).
  - Final `pnpm check --strict` run recorded on PR head.
