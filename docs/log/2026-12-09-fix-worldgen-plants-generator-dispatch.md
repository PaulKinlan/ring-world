# 2026-12-09 — Fix floating trees on pluggable world generators (`placePlants` / `plantCover` / `speciesDensity` generator dispatch)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-worldgen-plants-generator-dispatch`
- **Scope:** `packages/worldgen/src/life/placement/{density,place,job,generator-grounding.test}.ts` + this log file

## Problem found during live Chrome Apple Metal 3 showcase audit
On `origin/main` (`db6859d4`), inspecting real Chrome Apple Metal 3 screenshots of non-default pluggable world generators (`volcanic-caldera-v1`, `glacial-icecap-v1`, `braided-delta-v1`) revealed entire forests of trees floating hundreds of metres up in the sky above the terrain.

**Root cause:** `packages/worldgen/src/terrain/{tile,layers,ground}.ts` all dispatched through `resolveNonDefaultGenerator(ctx.spec)` for non-`'ring-v1'` generators, but `packages/worldgen/src/life/placement/{density,place}.ts` never checked `resolveNonDefaultGenerator(ctx.spec)`. As a result, `evalCellTerrainProb`, `evalTerrainFactors` (`plantCover`), and `speciesDensity` always sampled canonical `ring-v1` terrain heights (via the `ring-v1` WASM/TS pipeline) and `ring-v1` materials — placing every tree on all 12 non-default pluggable world generators at `ring-v1` elevations and allowing trees on O'Neill Option B glass window strips.

## Fix
- **`packages/worldgen/src/life/placement/density.ts`**:
  - Dispatches `resolveNonDefaultGenerator(ctx.spec)` in `evalCellTerrainProb`, `evalTerrainFactors` (`plantCover`), and `speciesDensity`.
  - Canonical `'ring-v1'` (`customGen === null`) takes the exact existing WASM/JS path with zero behavioral or numeric change.
  - Non-default pluggable generators evaluate exact `customGen.heightAt(ctx, ...)` and `customGen.materialAt(ctx, ..., h)` with early water/foundation/altitude/material/slope rejection and wrap-safe finite-difference slopes.
- **`packages/worldgen/src/life/placement/place.ts`**: Skips unused `ring-v1` river/lake `gatherRegion` / `prepareTileCarveFast` work when a non-default pluggable generator is active.
- **`packages/worldgen/src/life/placement/job.ts`**: Imports `../../generators/registry.ts` so `genPlants` worker handlers always have every built-in pluggable generator registered.
- **`packages/worldgen/src/life/placement/generator-grounding.test.ts`**: Pins bit-exact `hInst === Math.fround(heightAt(ctx, ts0, localS, u))` and non-water/non-foundation placement across all 13 built-in pluggable generators, plus exact `0` trees and `0` `plantCover` on O'Neill Option B glass window strips.

## Verification
- `node tools/check/src/cli.ts`: **16/16 checks PASS** (`layers`, `imports`, `determinism`, `task files`, `wgsl`, `lockfile`, `decisions`, `models`, `perf-now`, `exports`, `wasm-budget`, `no-innerhtml`, `no-aw-ui-hidden`, `ui-hygiene`, `content-manifest`, `test-hygiene`).
- `./node_modules/.bin/biome check packages/worldgen/src/life/placement/`: **17 files, 0 issues**.
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **0 errors**.
- `@arcward/worldgen` Node Vitest (`src/life/placement/`): **5/5 files, 25/25 PASS (`3.57 s`)** — including `golden.test.ts` (bit-exact `ring-v1` preservation), `placement-wasm.test.ts` (WASM vs TS parity), and `generator-grounding.test.ts` (all 13 built-in generators + O'Neill Option B window strips).
- **Live Chrome Apple Metal 3 visual verification (`1440×900`, inspected by eye before & after, `0` console/page/WebGPU errors):**
  - `/r/sankos-runhe?gen=volcanic-caldera-v1&flags=volcanic-embers,anticrepuscular-rays`: sky completely clear of floating trees; every palm/shrub rooted flush on caldera slopes.
  - `/r/haster-kelbun-zasgirle?gen=glacial-icecap-v1&flags=diamond-dust,iceberg-drift`: zero floating sky conifers; every frosted pine grounded with snow shadows.
  - `/r/fullan-nerher-hosnun?gen=braided-delta-v1&flags=sun-glitter,sky-flocks,water-caustics`: zero floating tree wall; flat horizon treeline grounded on delta islands at flat **`60 fps` (`16.7 ms avg / 16.7 ms worst`)**.
