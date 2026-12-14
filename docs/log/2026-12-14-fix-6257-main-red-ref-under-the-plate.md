# Fix Log: Refresh `ref-under-the-plate` & `ref-into-the-ground` Visual Baselines (#6257)

**Issue:** #6257 (`main-red`)
**Author:** `[antigravity render-terrain]`
**Branch:** `antigravity/fix-6257-main-red-ref-under-the-plate`

## Bisect & Visual Root Cause

On `origin/main` (`0f1db9436`), `@arcward/tool-bench` `visual/visual.test.ts` failed solely on `ref-under-the-plate` (`3.65%` changed, `2101/57600 px`, threshold `2.5%`). Bisecting across the recent visual commits on `main`:

| Commit | Change | `ref-under-the-plate` | `ref-into-the-ground` |
| --- | --- | --- | --- |
| `b890e665c` | `#6231` Horizon skirt Early-Z | `2.48%` (`PASS`) | `0.95%` (`PASS`) |
| `1527c2b9a` | `#6224` Smooth terrain silhouettes (`height-soften.ts`) | `3.27%` (`FAIL`, `+0.79%`) | `1.97%` (`PASS`, `+1.02%`) |
| `c57848306` | `#6226` Water pass low/far opt | `3.37%` (`FAIL`, `+0.10%`) | `2.03%` (`PASS`) |
| `d9f90da74` | `#6228` Cloud `pureSky` classification fix | `3.62%` (`FAIL`, `+0.25%`) | `2.35%` (`PASS`) |
| `0f1db9436` | `origin/main` head | `3.65%` (`FAIL`) | `1.87%–2.35%` (`PASS`, near threshold) |

Inspecting the captured `ref-under-the-plate` and `ref-into-the-ground` side-by-side baseline, current, and pixel-diff PNGs on `apple · metal-3` confirmed:
- The diff traces the softened mountain ridge silhouettes & horizon cusps introduced intentionally by `#6224` (`height-soften.ts`), plus subtle distant cloud edge refinement from `#6228` (`pureSky`).
- No rendering regressions, artifacts, or geometry corruption are present.

## Changes

- Regenerated `tools/bench/visual/baselines/software/ref-under-the-plate.png`, `tools/bench/visual/baselines/software/ref-into-the-ground.png`, and `tools/bench/visual/baselines/manifest.json` via:
  `node tools/bench/visual/cli.ts --allow-hardware-baseline --update --shots ref-under-the-plate,ref-into-the-ground`
- Verified full `@arcward/tool-bench` browser visual suite and exact-head `pnpm check --strict`.
