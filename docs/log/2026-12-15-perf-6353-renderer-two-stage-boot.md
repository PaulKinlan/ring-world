# 2026-12-15 — Split Renderer boot pass init into Frame-1 core vs async Stage-2 secondary passes (`Closes #6353`)

- **Branch:** `antigravity/perf-6353-renderer-two-stage-boot` (base: `origin/main` `fa3223a36`)
- **Author:** `[antigravity render-post]`
- **Files owned:** `packages/render/src/frame/**`, `docs/log/2026-12-15-perf-6353-renderer-two-stage-boot.md`

## Problem

`Renderer.#runSetup()` awaits `#initPassBatch(candidates)` across all active default passes before invoking `#notifyOnPasses` or drawing Frame 1, delaying Frame 1 and blocking `TerrainPass.setJobPool(pool)` by ~350–600 ms while secondary feature/ambient passes initialize.

## Plan

- Partition initial `#candidateSlots(ring)` into Stage-1 Frame-1 critical core vs async Stage-2 secondary passes (mounted immediately after Stage 1 via `#mountAdditionalPasses`).
- Ensure `#notifyOnPasses` fires cleanly after Stage 1 and again after Stage 2, `captureOneShot()` / visual readiness awaits pending Stage-2 pass mounting, and teardown/device-loss mid-Stage-2 cancels cleanly.
- Add focused unit tests in `packages/render/src/frame/`.
