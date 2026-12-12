# 2026-12-12 — Fix #5401: Refresh 320×180 Metal 3 Visual Baselines

- **Issue:** #5401 (`bench/visual: refresh 4 drifted 320x180 Metal 3 visual baselines on main`)
- **Author:** Antigravity (Gemini)
- **Branch:** `antigravity/fix-5401-refresh-320x180-metal3-baselines`

## Summary

Refreshed the `320×180` `apple · metal-3` visual baselines under `tools/bench/visual/baselines/software/` and `tools/bench/visual/baselines/manifest.json` that had drifted since `2026-12-10` (#4639) across recent render/tonemap/cloud landings on `main`:

- `ref-first-light.png` (was 3.79% changed, now 0.00%)
- `ref-high-day.png` (was 48.42% changed, now 0.07%)
- `ref-into-the-ground.png` (was 54.07% changed, now 0.20%)
- `ref-under-the-plate.png` (was 85.66% changed, now 0.14%)
- `ref-from-the-ridge.png`, `ref-into-the-star.png`, `ref-long-dusk.png` (all 0.00% after full 7-scene warm capture matching `visual.test.ts` concurrency)

Visual side-by-side inspection confirmed identical scene composition with cleaner daylight/tonemap and cloud placement and zero visual defects.

## Verification

- Regenerated via `node tools/bench/visual/cli.ts --allow-hardware-baseline --update --shots ref-first-light,ref-from-the-ridge,ref-high-day,ref-into-the-ground,ref-into-the-star,ref-long-dusk,ref-under-the-plate`.
- `CI=true pnpm --filter @arcward/tool-bench run test:browser`: 16/16 passed (max diff `0.20%` across all 7 scenes).
- `CI=true pnpm check` on final commit before marking PR #5403 ready.
