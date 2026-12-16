# 2026-12-16 — Modularize `packages/render/src/device/vram.ts` (#7120)

- **Role:** `[antigravity worker]`
- **Issue:** Closes `#7120` (Refs `#5374`)

## Summary

Split `packages/render/src/device/vram.ts` (915 LOC) into cohesive, acyclic submodules (`<= 600` LOC each) while preserving 100% export parity and zero behavioral or performance changes:

- `packages/render/src/device/vram-estimate.ts` (303 LOC) — texture/buffer VRAM size estimators, format block layouts, subsystem classifier, and shared constants/types.
- `packages/render/src/device/vram-tracker.ts` (382 LOC) — `VramTracker`, `attachVramTracker`, `vramTrackerFor`, `VramSnapshot`, `VramTrackerOptions`, and rate-limited `mem.gpu.est` telemetry.
- `packages/render/src/device/vram-governor.ts` (240 LOC) — `VramGovernor`, `vramCeilingForQuality`, `VramGuidance`, `VramGovernorOptions`, and hysteresis-guarded `FrameHooks` wrapper.
- `packages/render/src/device/vram.ts` (30 LOC) — thin barrel re-exporting 100% of the public API.
- `packages/render/src/device/vram-barrel.test.ts` (95 LOC) — structural invariants (export parity, `<= 600` LOC per file, acyclic import DAG, no extra wall-clock timer calls).
- `tools/check/src/ratchets/god-files-allowlist.json` — removed `"packages/render/src/device/vram.ts": 915`.

## Checks

- Stage-1 (`5ac5728ea`, `--strict --browser=none`, `0` Chromium): `pnpm check passed on 5ac5728ea in 51 s` (repo checks `4.7 s`, `10/10` tasks, `bundle-budget` passed).
- Stage-2 cold (`9deafe8c9`, merged `origin/main@00d6af9fa`):
  - `pnpm check passed on 9deafe8c9 in 128 s` (repo checks `5.4 s`, `@arcward/render:test:browser` `181 passed | 1 skipped (182)`, `566 passed | 1 skipped (567)` in `48.55 s`).
  - `@arcward/tool-bench test:browser`: `17 passed (17)` in `31.54 s` (`7/7` `apple · metal-3` visual refs: `ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `0.29%`, `ref-into-the-ground` `0.03%`, `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `0.24%`).
- Final exact-head `pnpm check` receipt posted on PR `#7121`.
