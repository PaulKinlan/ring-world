# 2026-12-15 — Split Renderer boot pass init into Frame-1 core vs async Stage-2 secondary passes (`Closes #6353`)

- **Branch:** `antigravity/perf-6353-renderer-two-stage-boot` (base: `origin/main` `fa3223a36`)
- **Author:** `[antigravity render-post]`
- **Files owned:** `packages/render/src/frame/**`, `docs/log/2026-12-15-perf-6353-renderer-two-stage-boot.md`

## Problem

`Renderer.#runSetup()` awaits `#initPassBatch(candidates)` across all active default passes before invoking `#notifyOnPasses` or drawing Frame 1, delaying Frame 1 and blocking `TerrainPass.setJobPool(pool)` by ~350–600 ms while secondary feature/ambient passes initialize.

## Changes

- **`packages/render/src/frame/boot-stages.ts`:**
  - Added `STAGE1_BOOT_PASS_IDS` (`atmosphere-hifi`, `sky`, `hifi-sky`, `atmo-hifi-apply`, `atmosphere`, `terrain`, `horizon-skirt`, `water`, `resolve`, `post`, `debug` — `<= 8` active on bare `/`, including `post` so Frame 1 uses ACES tonemap + starts auto-exposure adaptation on Frame 1 rather than flipping tonemappers mid-boot, keeping `ref-into-the-ground` at `1.36%` instead of `84.01%`).
  - Added `partitionBootSlots(candidates, twoStageBoot)` to split lazy-boot candidates into Stage-1 Frame-1 core vs deferred Stage-2 secondary passes while keeping curated/explicit `opts.passes` tests atomic.
  - Added `Stage2BootScheduler` (queues Stage-2 slots with `STAGE2_FALLBACK_DELAY_MS = 32` ms fallback, upgrades immediately to `setTimeout(..., 0)` after Frame 1 finishes via `scheduleAfterFrame1()`, tracks active `#mountAdditionalPasses` promises across ring reconciliations/micro-ecology mounts, and provides `waitUntilSettled()` + `cancelPending()`).
  - Extracted `loadPassSlot` into `boot-stages.ts`.
- **`packages/render/src/frame/pass-targets.ts`:**
  - Extracted `publishSceneWorkloadGauges(passes)` so `renderer.ts` drops to `1859` LOC (below the `1867` ratchet cap).
- **`packages/render/src/frame/renderer.ts`:**
  - Pre-warms and initializes Stage-1 core passes first in `#runSetup()` / `#initPasses()`, installs + syncs + notifies `#notifyOnPasses(ring)` immediately (`TerrainPass.setJobPool` starts streaming L12 tiles without waiting for secondary passes), draws Frame 1 with Stage-1 core, then mounts Stage-2 passes asynchronously in canonical `PASS_ORDER` and notifies `#notifyOnPasses` again.
  - `captureOneShot()` and `whenPassesSettled()` await pending Stage-1/Stage-2 mounts (kicking Stage 2 immediately with zero fallback delay) while preserving concurrent capture guards and clean teardown/device-loss cancellation (`#teardown()` cancels timers/pending Stage 2 and increments `#reconcileGen`).
- **`packages/render/src/frame/boot-stages.test.ts`:**
  - Added 4 focused unit tests covering real `discoverLazyPasses()` partitioning (`<= 8` core passes for both `atmo-hifi` and M1 fallback), Stage-1 Frame-1 draw + `onPasses` before Stage 2 resolves followed by canonical `PASS_ORDER` Stage-2 mounting with pre-buffered `setShaderDebug`/`setSidekickState` hooks, `captureOneShot()` waiting for Stage 2, and clean cancellation on mid-Stage-2 `destroy()` and device loss.

## Verification

- Stage 1 (`0` Chromium):
  - `pnpm --filter @arcward/render exec vitest run --project node src/frame/`: 19 files, 135 tests passed.
  - `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`: passed in 44 s (`9ad33b7d9`).
- Stage 2 (merged `origin/main@9b0adf750`):
  - `env -u CI pnpm --filter @arcward/tool-bench test:browser`: `17/17` passed (`13.74s`; `ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `2.36%`, `ref-into-the-ground` `1.41%`, `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `1.53%`).
  - Final `pnpm check --strict` run recorded on PR head.
