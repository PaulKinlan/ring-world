# 2026-12-16: Modularize `packages/sim/src/hydro-skimmer/model.ts` (#7033)

- **Task / Issue:** `#7033` (Refs `#5374`)
- **Branch:** `antigravity/sim-hydro-skimmer-model-split-7033`
- **Base `origin/main`:** `356353134`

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
- Stage-1: pending `env -u CI pnpm check --strict --browser=none`.
