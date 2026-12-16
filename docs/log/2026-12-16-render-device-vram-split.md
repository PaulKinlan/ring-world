# 2026-12-16 — Modularize `packages/render/src/device/vram.ts` (#7120)

- **Role:** `[antigravity worker]`
- **Issue:** Closes `#7120` (Refs `#5374`)

## Summary

Split `packages/render/src/device/vram.ts` (915 LOC) into cohesive, acyclic submodules (`<= 600` LOC each) while preserving 100% export parity and zero behavioral or performance changes:

- `packages/render/src/device/vram-estimate.ts` — texture/buffer VRAM size estimators, format block layouts, subsystem classifier, and shared constants/types.
- `packages/render/src/device/vram-tracker.ts` — `VramTracker`, `attachVramTracker`, `vramTrackerFor`, `VramSnapshot`, `VramTrackerOptions`, and rate-limited `mem.gpu.est` telemetry.
- `packages/render/src/device/vram-governor.ts` — `VramGovernor`, `vramCeilingForQuality`, `VramGuidance`, `VramGovernorOptions`, and hysteresis-guarded `FrameHooks` wrapper.
- `packages/render/src/device/vram.ts` — thin barrel re-exporting 100% of the public API.
- `packages/render/src/device/vram-barrel.test.ts` — structural invariants (export parity, `<= 600` LOC per file, acyclic import DAG, no extra wall-clock timer calls).
- `tools/check/src/ratchets/god-files-allowlist.json` — removed `"packages/render/src/device/vram.ts": 915`.

## Checks

- Stage-1 verification recorded on PR comments.
