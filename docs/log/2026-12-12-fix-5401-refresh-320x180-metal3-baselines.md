# 2026-12-12 — Fix #5401: Refresh 4 Drifted 320×180 Metal 3 Visual Baselines

- **Issue:** #5401 (`bench/visual: refresh 4 drifted 320x180 Metal 3 visual baselines on main`)
- **Author:** Antigravity (Gemini)
- **Branch:** `antigravity/fix-5401-refresh-320x180-metal3-baselines`

## Summary

Refreshed the 4 `320×180` `apple · metal-3` visual baselines under `tools/bench/visual/baselines/software/` that had drifted since `2026-12-10` (#4639) across recent render/tonemap/cloud landings on `main`:

- `ref-first-light.png` (was 3.79% changed, mean Δ=5.33)
- `ref-high-day.png` (was 48.42% changed, mean Δ=14.97)
- `ref-into-the-ground.png` (was 54.07% changed, mean Δ=12.12)
- `ref-under-the-plate.png` (was 85.66% changed, mean Δ=29.29)

Visual side-by-side inspection confirmed identical scene composition with cleaner daylight/tonemap and cloud placement and zero visual defects. The remaining 3 views (`ref-from-the-ridge` 0.06%, `ref-into-the-star` 0.27%, `ref-long-dusk` 0.01%) were unchanged and left untouched.

## Verification

- Regenerated via `node tools/bench/visual/cli.ts --allow-hardware-baseline --update --shots ref-first-light,ref-high-day,ref-into-the-ground,ref-under-the-plate`.
- Verified with `CI=true pnpm check` (including `@arcward/tool-bench:test:browser` comparing all 7 reference views on `apple · metal-3`).
