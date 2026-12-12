# 2026-12-11 — #5287 Suit/Glider handoff yield, Glider base FOV, and closed-cylinder craftAxisClearanceM

- **Issue:** #5287
- **Branch:** `antigravity/fix-5287-craft-glider-cylinder`
- **Author:** `[antigravity gemini-flash-next]` (`player-controller`)

## Plan
1. `packages/sim/src/craft/system.ts`: Yield Suit dash activation cleanly while `isGliderControllingView(world)` is active so Space flare during MV2 Glider flight never hijacks view control with stale pre-glide `playerState` velocity; mirror live glider telemetry and recharge capacitor peacefully.
2. `packages/sim/src/thermals/system.ts`: Pass and restore `getBaseFovRad(world)` instead of hardcoded `DEFAULT_FOV_RAD` across deploy, active glide, yield, ring-change, and touchdown.
3. `packages/sim/src/craft/{step.ts,state.ts,wasm.ts,wasm/live.ts,wasm/craft-kernel.wat,wasm/live-kernel.wat}`: Thread `craftAxisClearanceM(ring)` consistently through TS, batch WASM, and live WASM (`f64[74]` / byte `592` + `pkEnds` cache check), eliminating the closed O'Neill cylinder `1,000 m` axis floor truncation & TS/WASM divergence.
4. Rebuild both `.wasm` kernels via `build.ts` / `live-build.ts`, add differential/parity/integration regression tests, run off-GPU `pnpm check --strict --browser=none`, and submit for Part-1 verification.

_In progress._
