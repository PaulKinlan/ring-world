# 2026-12-16: Modularize `packages/sim/src/hydro-skimmer/model.ts` (#7033)

- **Task / Issue:** `#7033` (Refs `#5374`)
- **Branch:** `antigravity/sim-hydro-skimmer-model-split-7033`
- **Base `origin/main`:** `cb94a7156` (branched from `356353134`, merged `origin/main@6a83d259e` & `origin/main@cb94a7156`)

## What changed

Split `packages/sim/src/hydro-skimmer/model.ts` (`1,191` LOC) into cohesive, strictly acyclic `<= 600` LOC submodules while preserving 100% of value/type exports, pure IEEE-754 float64 arithmetic (zero banned transcendental/clock/random calls), zero-allocation per-step hot paths, and WASM fast-path integration:

- `packages/sim/src/hydro-skimmer/model-math.ts` (`192` LOC): IEEE-754 `exactSkimmerSqrt`, `exactSkimmerHypot2`, `exactSkimmerHypot3`, scalar helpers (`normZero`, `clamp`, `smoothstep01`, `normalizeFlowDir`), hydrofoil drag constants, and RingSpec / seam-safe `RingPos` utilities (`isValidHydroSkimmerRing`, `isFiniteHydroSkimmerPos`, `offsetHydroSkimmerPosInPlace`).
- `packages/sim/src/hydro-skimmer/model-evaluate.ts` (`504` LOC): reusable channel/craft parameter scratch (`createChannelCraftParams`, `resolveChannelCraftParamsInto`), telemetry scratch factory (`createHydroSkimmerTelemetry`), instantaneous hydrodynamics/cavitation/Coriolis/glider-handoff core (`evaluateHydroSkimmerCore`, `evaluateHydroSkimmerInto`, `evaluateHydroSkimmer`), and spin/anti-spin comparison (`compareHydroSkimmerDirections`).
- `packages/sim/src/hydro-skimmer/model-step.ts` (`309` LOC): midpoint live state factory (`createHydroSkimmerState`) and zero-allocation stepper (`stepHydroSkimmerCore`, `stepHydroSkimmer`).
- `packages/sim/src/hydro-skimmer/model-run.ts` (`287` LOC): WASM-accelerated continental river skim run solver with pure TS fallback (`solveRiverSkimRun`).
- `packages/sim/src/hydro-skimmer/model.ts` (`19` LOC): thin public facade re-exporting all 13 public functions unchanged.
- `packages/sim/src/hydro-skimmer/model-split.test.ts` (`82` LOC): locks exact export parity against `public.ts`, `<= 600` LOC per file, and strictly acyclic relative import DAG.
- `tools/check/src/ratchets/god-files-allowlist.json`: removed `"packages/sim/src/hydro-skimmer/model.ts": 1191` (`-1,191` cap LOC).

## Checks & measurements

- `pnpm --filter @arcward/sim exec vitest run src/hydro-skimmer/`: `3/3` test files (`13/13` tests) passed (`eval+solveRiverSkimRun: norm=0.0111ms/call <= 0.05ms`; `2000-step solveRiverSkimRun: norm=0.1344ms <= 2.0ms`).
- Stage-1 pre-merge (`351f7868b`): `pnpm check passed on 351f7868b in 71 s` (`env -u CI pnpm check --strict --browser=none`, `repo checks` `24/24`, `14/14` tasks incl. `@arcward/sim:test:node` `123 passed | 1 skipped (124)` / `951 passed | 1 skipped (952)`, `@arcward/web:test:node` `494/494` / `2,967/2,967`, `bundle-budget: passed`, `0` Chromium).
- Stage-1 post-merge (`cf25fa02c`, `origin/main@6a83d259e`): `pnpm check passed on cf25fa02c in 83 s` (`env -u CI pnpm check --strict --browser=none`, `repo checks` `24/24`, `14/14` tasks incl. `@arcward/sim:test:node` `124 passed | 1 skipped (125)` / `953 passed | 1 skipped (954)`, `@arcward/web:test:node` `494/494` / `2,967/2,967`, `bundle-budget: passed`, `0` Chromium).
- Stage-2 (`488728cce`, `origin/main@cb94a7156`): `pnpm check passed on 488728cce in 71 s` (`repo checks` `24/24`, `14/14` tasks incl. `@arcward/sim:test:node` `124 passed | 1 skipped (125)` / `953 passed | 1 skipped (954)`, `@arcward/web:test:node` `495/495` / `2,969/2,969`, `bundle-budget: passed`, `@arcward/sim:test:browser` `1 passed (1)` / `3 passed (3)` in `4.6 s`).
