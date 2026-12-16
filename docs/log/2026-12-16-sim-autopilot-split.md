# 2026-12-16 — Modularize `packages/sim/src/autopilot/autopilot.ts` (#7082, Refs #5374)

- **Owner:** `[antigravity worker]`
- **Task:** #7082 (`Refs #5374`) — final `>= 1,000` LOC runtime file in `packages/sim/src/`

## Changes

Split `packages/sim/src/autopilot/autopilot.ts` (`1,023` LOC) into acyclic, cohesive `<= 600` LOC submodules under `packages/sim/src/autopilot/autopilot/`:

- `packages/sim/src/autopilot/autopilot/math.ts` — IEEE-754 deterministic `detHypot2`, `detAtan2`, `clamp`, `smoothstep`, `wrapAngleDelta`, and `HALF_PI` / `G0_MPS2`.
- `packages/sim/src/autopilot/autopilot/types.ts` — public constants, types/interfaces, and zero-allocation `createFlightAutopilotState` / `resetFlightAutopilotState`.
- `packages/sim/src/autopilot/autopilot/geometry.ts` — `resolveAutopilotBandPairs`, `wrapAutopilotAbsS`, `isAutopilotPosOnOptionBWindow`, `wrapPosIntoScratch`, `resolveCruisePreset`, and `sampleHeightAtAbs`.
- `packages/sim/src/autopilot/autopilot/ts-stepper.ts` — `stepFlightAutopilotTs` (0-ULP bit-identical TS fallback to `autopilot-kernel.wat`, zero per-step heap allocations).
- `packages/sim/src/autopilot/autopilot/wasm-pack.ts` — `packAutopilotSlot` and `unpackAutopilotSlot` for the WASM batch/slot runtime.
- `packages/sim/src/autopilot/autopilot.ts` — `<= 600` LOC WASM/TS dispatcher (`stepFlightAutopilot`, `stepFlightAutopilotBatch`) + 16-symbol runtime and 8-type barrel re-export.
- `packages/sim/src/autopilot/autopilot-barrel.test.ts` — structural parity, `<= 600` LOC bound, acyclic import DAG, and zero `performance.now()` regression test.
- `tools/check/src/ratchets/god-files-allowlist.json` — removed `"packages/sim/src/autopilot/autopilot.ts": 1023` (`-1,023` cap LOC).

## Checks

- Targeted `packages/sim` Node tests (`src/autopilot/`): verified 100% pass (deterministic cruise/intercept/orbit/circuit, O'Neill cylinder corridor guards, WAT/WASM 0-ULP parity, and barrel structure).
- Full Stage-1 `pnpm check --strict --browser=none` (`0` Chromium): recorded on the PR.
