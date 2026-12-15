# Fix main-red visual reference failures from tree LOD/azimuth dithering (#6293)

- **Date:** 2026-12-14
- **Author:** `[antigravity render-taa]`
- **Issue:** #6293
- **Branch:** `antigravity/fix-6293-main-red-visual-refs`

## Root Cause
Bisecting `origin/main` (`4fa1001d1`) against `63be07ae2` (`#6276`, which passed `17/17` reference views at `0.03%–1.24%`) isolated the `ref-high-day` (`8.40%–8.72%`), `ref-into-the-ground` (`2.59%`), and `ref-under-the-plate` (`2.49%–2.76%`) visual regressions to commit `aaaadcd35` (`#6289`):
1. `packages/render/src/trees/bands.ts`: changing `altitudeBandFactor(aglM)` from `Math.sqrt(t)` to `t * t * (3 - 2 * t)` reduced the aerial Band-1/Band-2 distance boost at mid-altitude (`alt = 140 m` in `ref-high-day`), shifting mid-ground forest canopies into darker Band-1/Band-2 transitions (`8.72%` -> `3.30%` when restored, and dropping `ref-under-the-plate` back from `2.76%` to `1.38%`). `advanceSmoothedAglM` already smooths AGL changes across frames.
2. `packages/render/src/trees/impostor-draw.wgsl`: dithering across `azFrac` in `(0.2, 0.8)` (`60%` of every `45 deg` azimuth bin) stippled distant impostor crown silhouettes and normals (`3.30%` on `ref-high-day`), whereas narrowing the cross-fade band around the `22.5 deg` seam to `(0.42, 0.58)` eliminates the hard `45 deg` snap while keeping `84%` of orientations single-slice.

## Fix
- Restored `Math.sqrt(t)` in `packages/render/src/trees/bands.ts` and updated `packages/render/src/trees/bands.test.ts`.
- Narrowed the azimuth dither seam window in `packages/render/src/trees/impostor-draw.wgsl` from `(0.2, 0.8)` to `(0.42, 0.58)`.

## Verification
- `pnpm --filter @arcward/render exec vitest run src/trees/bands.test.ts src/trees/impostors.test.ts`: `2/2` files, `17/17` tests passed (`311 ms`).
- `@arcward/tool-bench test:browser` (`visual/visual.test.ts`, 2 consecutive runs, `17/17` PASS):
  - `ref-from-the-ridge`: `1.24%`
  - `ref-first-light`: `0.02%`
  - `ref-high-day`: `1.77%` / `2.24%` (down from `8.40%–8.72%`)
  - `ref-into-the-ground`: `1.35%` / `1.42%` (down from `2.59%`)
  - `ref-into-the-star`: `0.17%`
  - `ref-long-dusk`: `0.04%`
  - `ref-under-the-plate`: `0.97%` / `1.06%` (down from `2.76%`)
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`: running on final commit.
