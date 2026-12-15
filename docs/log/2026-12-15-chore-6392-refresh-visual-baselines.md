# Session Log: Refresh `ref-high-day`, `ref-into-the-ground`, and `ref-under-the-plate` Visual Baselines (#6392)

**Issue:** #6392  
**Author:** `[antigravity render-taa]`  
**Branch:** `antigravity/chore-6392-refresh-visual-baselines` (`origin/main@1d159ce01`)

## Visual Audit & Root Cause

On `origin/main@1d159ce01`, `@arcward/tool-bench test:browser` (`apple · metal-3`, `320x180`, `2.50%` `DEFAULT_MAX_DIFF_RATIO` ceiling) measured:

- `ref-into-the-ground`: `1.74%–2.51%` (`mean Δ=2.06–6.90`) against `efe61c754` (Dec 14)
- `ref-high-day`: `2.02%–2.54%` (`mean Δ=5.71–6.53`) against `2a5af3743` (Dec 12)
- `ref-under-the-plate`: `1.98%–1.99%` (`mean Δ=4.51–4.52`) against `efe61c754` (Dec 14)

Side-by-side inspection of baseline, current, and pixel-diff PNGs confirmed zero rendering regressions:

1. `ref-into-the-ground`: diffs sit strictly along upper sunlit mountain ridges and jagged crests where `#6384` (`syncSoftenedLayerSlopes`, `1400..2600 m` smooth slope blend, `ridgeRestraint`) and `#6330` (cavity-AO separation and Schlick GGX land specular) removed sharp crest faceting.
2. `ref-high-day`: diffs sit on foreground canopies, ocean wave glints, and shoreline transitions upgraded cumulatively across `#6248`, `#6316`, `#6330`, and `#6348` since `2a5af3743` (with `±0.5%` foliage/cloud-edge settle jitter pushing runs near or past `2.50%`).

## Changes

- Refreshed `tools/bench/visual/baselines/software/ref-high-day.png`, `tools/bench/visual/baselines/software/ref-into-the-ground.png`, `tools/bench/visual/baselines/software/ref-under-the-plate.png`, and `tools/bench/visual/baselines/manifest.json` (`updatedAt`: `2026-12-15T03:25:20.711Z`) via:
  `env -u CI node tools/bench/visual/cli.ts --allow-hardware-baseline --update --shots ref-high-day,ref-into-the-ground,ref-under-the-plate`

## Checks

- `env -u CI pnpm --filter @arcward/tool-bench test:browser`: `17/17` passed (`13.61 s`, `apple · metal-3`):
  - `ref-high-day`: `0.42%` changed (`240/57600 px`, `mean Δ=1.25`)
  - `ref-into-the-ground`: `0.05%` changed (`27/57600 px`, `mean Δ=0.81`)
  - `ref-under-the-plate`: `0.00%` changed (`2/57600 px`, `mean Δ=0.23`)
  - `ref-from-the-ridge`: `1.24%`, `ref-first-light`: `0.02%`, `ref-into-the-star`: `0.17%`, `ref-long-dusk`: `0.04%`
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict`: pending commit
