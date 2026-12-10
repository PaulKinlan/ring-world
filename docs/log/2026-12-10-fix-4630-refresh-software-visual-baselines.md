# 2026-12-10: Refresh `320x180` visual baselines after `origin/main` drift (`#4630`)

- **Tool / Model:** Antigravity (`@render-trees`)
- **Branch:** `antigravity/fix-4630-refresh-software-visual-baselines`
- **Issue:** Closes `#4630`

## Root Cause

`tools/bench/visual/visual.test.ts` (`apple · metal-3`, `320x180`) drifted on `origin/main` after recent water/terrain rendering fixes (`#4585` low-tier water tile cache, terrain/shadow polish) left the `2026-12-09` baselines in `tools/bench/visual/baselines/software/` stale on 3 views (`ref-high-day` `12.87%`, `ref-into-the-ground` `6.84%`, `ref-under-the-plate` `5.56%`), causing `@arcward/tool-bench:test:browser` (`pnpm check`) to fail whenever `tools/bench/` changed.

## What Was Done

1. Ran `node tools/bench/visual/cli.ts --update --allow-hardware-baseline` against latest `origin/main` (`68acf646a`) on `apple · metal-3` (`darwin-arm64`).
2. Updated `tools/bench/visual/baselines/software/*.png` and `tools/bench/visual/baselines/manifest.json` (`320x180`, `low`, `isSoftwareAdapter: false`).
3. Visually inspected all 7 updated baseline PNGs (`ref-first-light`, `ref-from-the-ridge`, `ref-high-day`, `ref-into-the-ground`, `ref-into-the-star`, `ref-long-dusk`, `ref-under-the-plate`): crisp terrain, water, clouds, trees, shadow-plate edge, and arch spire with zero visual artifacts.

## Verification

- `pnpm install --frozen-lockfile --prefer-offline && pnpm check` (including `@arcward/tool-bench:test:browser` `visual/visual.test.ts` `14/14`) runs cleanly on this commit before pushing.
