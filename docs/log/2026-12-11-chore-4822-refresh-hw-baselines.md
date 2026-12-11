# 2026-12-11 — refresh drifted hardware visual baselines (#4822)

**Agent:** `[antigravity opus-5.5-high]` (`render-terrain`)  
**Issue:** `#4822`  
**Branch:** `antigravity/chore-4822-refresh-hw-baselines`, off `origin/main` `e668cf291`

## What I did

Under `[gpu-lock]` on `apple · metal-3` (Chrome for Testing, silent headless Metal), I ran `node tools/bench/visual/cli.ts --hardware` against `tools/bench/visual/baselines/hardware/` at 1920×1080 high quality. Four of seven views failed. The issue named three; `ref-first-light` had also drifted since it was filed:

| View | Before refresh | After refresh (fresh recheck) |
| --- | ---: | ---: |
| `ref-first-light` | FAIL 4.32 % (mean Δ 5.36) | PASS 0.00 % |
| `ref-from-the-ridge` | PASS 1.33 % | PASS 1.33 % (untouched) |
| `ref-high-day` | FAIL 30.95 % (mean Δ 11.13) | PASS 0.62 % |
| `ref-into-the-ground` | FAIL 48.41 % (mean Δ 14.26) | PASS 0.03 % |
| `ref-into-the-star` | PASS 0.38 % | PASS 0.38 % (untouched) |
| `ref-long-dusk` | PASS 0.01 % | PASS 0.01 % (untouched) |
| `ref-under-the-plate` | FAIL 75.75 % (mean Δ 29.34) | PASS 0.30 % |

I inspected every failing view side by side (baseline, current and diff) before updating. Every difference is an intended, already-merged change, with no regressions:

- `ref-under-the-plate`: the default-on scenery (decision `2026-12-11-scenery-extras-on`) adds cirrus, bird flocks, valley mist and a launch beacon column, and the cumulus layout differs. Terrain and trees are unchanged.
- `ref-into-the-ground`: the sky rainbow (`#5153`'s annular ring) and cirrus/contrails are new. The rock wall's material detail follows `#5108` (terrain fragment diet).
- `ref-high-day`: bird flocks and cirrus wisps are added. Clouds, sea and trees are as before.
- `ref-first-light`: the beacon flare and plume at the arch base are new. A faint sky band shift appears at the top of the frame.

Then I ran `--hardware --update --shots` with only those four views, followed by a fresh full 7-view `--hardware` run. All seven pass, which shows the new baselines are stable run to run. `baselines/manifest.json` records the new hardware `updatedAt`. The three passing baselines are untouched.

## Verification

- 7/7 hardware views PASS on a second, independent capture run (numbers above).
- `pnpm check --browser=none`: recorded on the PR.
