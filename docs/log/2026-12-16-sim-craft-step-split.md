# Sim craft step modular split (#7078, Refs #5374)

## Summary

Modularized `packages/sim/src/craft/step.ts` (`1,031` LOC) into acyclic `<= 600` LOC submodules under `packages/sim/src/craft/step/`:

- `packages/sim/src/craft/step/shared.ts` (`370` LOC): WeakMap aux state (`auxMap`, `resetCraftAux`), pre-allocated scratch buffers, `createCraftState`, `isCraftTier`, `isFinitePos`, `sanitisePos`, `sampleCraftSupport`, `advanceCapacitor`, `enforceEnvelopes`, and `updateTelemetry`.
- `packages/sim/src/craft/step/suit.ts` (`187` LOC): Tier 1 suit jet-dash integrator and capsule ground sweep (`stepSuitCraft`).
- `packages/sim/src/craft/step/mounted.ts` (`398` LOC): flycycle hover-cushion / predictive look-ahead and personal-ship RK2 substep integrator with swept anti-tunneling (`stepMountedCraft`).
- `packages/sim/src/craft/step/ts-stepper.ts` (`157` LOC): `stepCraftTs` and `stepCraftTrajectoryTs`.
- `packages/sim/src/craft/step.ts` (`116` LOC): WASM-first dispatch (`stepCraft`, `stepCraftTrajectory`) and barrel re-exports preserving all 12 runtime exports.
- `packages/sim/src/craft/step-barrel.test.ts` (`85` LOC): verifies 12/12 runtime exports, `<= 600` LOC cap, acyclic module DAG, and zero `performance.now()` calls.
- `tools/check/src/ratchets/god-files-allowlist.json`: removed `"packages/sim/src/craft/step.ts": 1031`.

## Verification and measurements

- `pnpm --filter @arcward/sim typecheck`: passed.
- Targeted `@arcward/sim` craft tests (`src/craft/` + `traversal-integration.test.ts`): `12/12` files (`84/84` tests) passed (`flycycle=0.58 us`, `ship=0.70 us`, budget `100 us`).
- Stage-1 check (`--strict --browser=none`, `0` Chromium): recorded on the PR.
