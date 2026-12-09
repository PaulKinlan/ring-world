# 2026-12-09 — Pluggable "Fist-of-God" Ringworld World Generator (`feat-worldgen-fist-of-god-generator`, #2219)

- **Agent / Model:** `worldgen-terrain` (`[antigravity gemini-pro-next]`)
- **Branch:** `antigravity/feat-worldgen-fist-of-god-generator`
- **Scope (`owns`):**
  - `packages/worldgen/src/generators/fist-of-god-v1.ts` (NEW)
  - `packages/worldgen/src/generators/fist-of-god-v1.test.ts` (NEW)
  - `packages/worldgen/src/generators/registry.ts` (minimal additive registration of `fistOfGodV1Generator`)
  - `packages/worldgen/src/generators/public.ts` (minimal additive export of `fistOfGodV1Generator`)
  - `packages/worldgen/src/generators/fjord-garden.test.ts` (replaced brittle 7-element exact `.toEqual` on `listWorldGenerators()` with `.toContain(...)` matching `archipelago-canyon.test.ts`)
  - `docs/log/2026-12-09-feat-worldgen-fist-of-god-generator.md`
  - Zero edits to `packages/core`, `packages/render`, `packages/ui`, `pnpm-lock.yaml`, or workflows.

## What was built

1. **`fist-of-god-v1` Pluggable `WorldGenerator` (`packages/worldgen/src/generators/fist-of-god-v1.ts`):**
   - Inspired by Larry Niven's iconic Ringworld underside-meteor impact mountain (**Fist of God**):
     - **Central stratospheric spire:** steep meteor-puncture cone (`~1.4x` relief amplitude, `> 1,200 m` on open rings; safely bounded `<= 0.18 * radiusM` on closed O'Neill cylinders) with 6-fold fluted glacial ribs and a subtle exposed Ringworld `foundation` summit scar.
     - **Terraced impact caldera ring wall & annular glacial moat:** 5-step concentric slump-terraced caldera wall encircling a perched meltwater moat around the central spire.
     - **Six radiating glacial meltwater canyons & stepped alluvial river deltas:** computed via a branch-cut-free 6-fold Chebyshev polynomial basis `(c6, s6)` on `(dx/r, dy/r)` with smooth radial twist, carving canyons through the caldera wall into 3-step terraced delta fans and deep coastal seas (`< -180 m` open ring, `< -15 m` cylinder) so water bathymetry works seamlessly for `sea-traffic` and `coastal-surf`.
     - **Sweeping flanking Spill Mountains:** periodic en-echelon ridge chains rising cleanly toward the Ringworld rims (`ends: 'rim'`) and O'Neill cylinder end caps (`ends: 'caps'`).
   - **Determinism & seam invariants:**
     - Pure `@arcward/detmath` (`clamp, dcos, dhypot, dsin, smoothstep`) + `@arcward/noise` (`fbm2, ridged2`) — zero `Math.random`, `Date.now`, `Math.sin/cos/exp/pow`, or `**`.
     - Strictly C1-smooth height composition everywhere (smooth `smoothstep` blends for annular glacial tarn basin & meltwater canyon river channel; zero discontinuous boolean height steps; strict `r <= 0.94 < 1.0` compact radial support inside each impact sector so every cell boundary has exact zero jump).
     - Exact circumferential seam continuity across `s = 0 / C` for **both odd (`builderPeriodS = 7, 11`) and even (`8, 12`) periods** via integer harmonics (`impactCount`, `spillHarm`).
     - Exact coarse-LOD wrap (`ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts`), verified on `islandThree` (`tilesAround0 = 320`, `level = 7`, `ts = 2` -> `s = 16,384 m`, no mis-wrap back to `ts = 0`).
2. **Comprehensive test suite (`packages/worldgen/src/generators/fist-of-god-v1.test.ts`):**
   - Verifies registry discovery & live dispatch, landform bathymetry/spire/caldera/canyon/spill-mountain profiles & material diversity, exact `s = 0 / C` seam continuity (including explicit `1 m` cross-seam & cross-cell-border continuity at every impact-sector boundary plus a dense `1 m` interior radial sweep verifying zero discontinuous height cliffs) for odd `builderPeriodS = 7` / `11` and even `8` / `12`, non-power-of-two `islandThree` L7 `ts = 2` coarse-LOD wrap, O'Neill cylinder scaling, overview row slicing, `groundFor` unit-normal capsule sweep, determinism, and Rule-9 L0 tile budget via `@arcward/perfkit` `measureBudget`.

## Verification & Measurements

- **L0 Tile Generation (`@arcward/perfkit` `measureBudget`, `rounds: 3, warmups: 1`, `0` raw `performance.now()`):**
  - `fist-of-god-v1 L0 tile`: **`14.88 ms`** normalised (`runnerFactor = 1.00`, real budget `20 ms`, Rule-9 `10x` CI cap `200 ms`).
- **Checks run:**
  - `pnpm exec biome check packages/worldgen/src/generators/`
  - `pnpm --filter @arcward/worldgen exec tsc --noEmit`
  - `pnpm --filter @arcward/worldgen exec vitest run --project node src/generators/` (`7/7` files, `27/27` tests PASS)
  - `node tools/check/src/cli.ts`
  - `pnpm --filter @arcward/web build`
