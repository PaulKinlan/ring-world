# 2026-12-14 — feat-6186: Organic smooth geometry & lofted silhouettes in modular fauna

- **Issue:** #6186
- **Branch:** `antigravity/feat-6186-smooth-fauna-geometry` (from `origin/main` `e2c7fbc21`)
- **Owner files:** `packages/render/src/fauna/**` + `docs/log/2026-12-14-feat-6186-smooth-fauna-geometry.md`

## Baseline (2026-12-14)

Command:
`pnpm --filter @arcward/render exec vitest run src/fauna/modular/assemble.test.ts src/fauna/fauna.test.ts src/fauna/modular-atlas.test.ts src/fauna/pass.test.ts`

- 4 test files, 26 tests passed (2.00s)
- 50-species LOD tri ranges: `LOD0=[1630..1926]`, `LOD1=[378..482]`, `LOD2=[144..156]`
- 3-LOD species compile timing: `best=0.647 ms` (`norm=0.237 ms`, `factor=3.51`, real budget `1.2 ms`)

## Plan

1. Weld north/south pole vertices in `addEllipsoid` (`packages/render/src/fauna/modular/primitives.ts`).
2. Upgrade `addPlate` from an 8-corner flat hexahedron wedge (`creaseDeg=35`) to a smooth contoured lenticular blade/vane loft while preserving crisp-edge support when `creaseDeg <= 40` is explicitly requested and keeping every source file `<= 600` LOC.
3. Upgrade `addAirfoil` (`packages/render/src/fauna/modular/spline-kit.ts`) to Catmull-Rom interpolate span stations and smoothly round/pinch tips, plus smoothly interpolate cross-section parameters along `addSplineTube`.
4. Upgrade LOD0/LOD1 appendage silhouettes and re-calibrate `estimateAppendageTris` / `computeLodBudget` (`assemble.ts`, `parts-body.ts`, `parts-head.ts`, `parts-limbs.ts`) within `[900..2600]` (LOD0), `[300..550]` (LOD1), `[110..190]` (LOD2), and `<= 1.2 ms` compile budget.
5. Add unit regression checks in `assemble.test.ts` and verify Stage 1 (`--browser=none`) and Stage 2 (full `--strict` after `[chromium-slot]`).
