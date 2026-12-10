# 2026-12-10 — `feat-173-sim-coriolis-hops` (Anti-Spin Ballistic Coriolis Hops, PR 1/2)

- **Tool / Model:** `[antigravity gemini-4-neon-high]` (`@render-terrain`)
- **Task:** `Refs #173` — Ring-Native Travel Mechanics: Anti-Spin Ballistic Coriolis Hops physics (`@arcward/sim`, PR 1/2)
- **Branch:** `antigravity/feat-173-sim-coriolis-hops`

## What Was Built

Implemented pure IEEE-754 float64 rotating-frame ballistic Coriolis hop physics grounded in `docs/design/01-physics-and-scale.md` and `docs/design/21-player-movement-and-camera.md`:

1. [`packages/sim/src/coriolis-hops/types.ts`](../../packages/sim/src/coriolis-hops/types.ts):
   - Core constants (`CORIOLIS_HOPS_FLAG`, `CORIOLIS_HOP_STANDARD_G_MPS2 = 9.80665`, `CORIOLIS_HOP_MIN_AXIS_CLEARANCE_M = 10`, `CORIOLIS_HOP_DEFAULT_STEP_S = 0.05`, `CORIOLIS_HOP_MAX_GRIP_FACTOR = 3.0`) and typed contracts (`CoriolisGravityState`, `MutableCoriolisGravityState`, `CoriolisHopLaunchInput`, `CoriolisHopStepState`, `CoriolisHopSolution`, `CoriolisDirectionalComparison`).
2. [`packages/sim/src/coriolis-hops/model.ts`](../../packages/sim/src/coriolis-hops/model.ts):
   - Exact rotating-frame gravity & acceleration evaluator (`evaluateCoriolisGravity`, zero-alloc `evaluateCoriolisGravityInto`, `computeSpinwardGripFactor`):
     - `v_spin = sqrt(g_0 * r)`, `omega = v_spin / r`, `r_eff = max(10, r - h)`
     - `g_eff = (omega * r_eff + v_s)^2 / r_eff` (at surface `h = 0`: `(v_spin + v_s)^2 / r`, reaching exact `0` at anti-spinward cancellation `v_s = -v_spin`, lightening anti-spinward `v_s < 0`, and increasing spinward high-grip banking traction `spinwardGripFactor = clamp(g_eff / g_0, 0, 3)` when `v_s > 0`)
     - Exact cylindrical Coriolis + curvature accelerations: `a_s = 2 * omega * v_h + (v_s * v_h) / r_eff`, `a_u = 0`, `a_h = -g_eff`
   - 4th-order Runge-Kutta (RK4) ballistic hop solver & live fixed-tick integrator (`solveCoriolisHop`, `createCoriolisHopState`, `stepCoriolisHop`, `compareDirectionalHops`) with secant-refined touchdown root finding, exact angular-momentum conservation drift metric, flat-ground baseline comparison, and overflow-safe / `s = 0` seam-safe `offsetCoriolisHopPosInPlace` (`ts0 = 1e308` safe, `-0 -> +0`, `NaN`/degenerate `RingSpec` rejected cleanly).
   - Pure IEEE-754 `exactSqrt` (binary64 exponent halving + 6 Newton-Raphson iterations) and overflow-safe `exactHypot2`/`exactHypot3` with zero banned transcendental, `**`, clock, or random APIs.
3. [`packages/sim/src/coriolis-hops/public.ts`](../../packages/sim/src/coriolis-hops/public.ts) & [`packages/sim/src/index.ts`](../../packages/sim/src/index.ts):
   - Public barrel exported via `node --experimental-strip-types tools/check/src/exports-cli.ts --write --mode public --pkg packages/sim`.
4. [`packages/sim/src/coriolis-hops/coriolis-hops.test.ts`](../../packages/sim/src/coriolis-hops/coriolis-hops.test.ts):
   - 5 Node tests (`--repeats 10`) verifying IEEE-754 `exactSqrt`/`exactHypot2`/`exactHypot3` precision (`< 1e-14`), `g_eff = (v_spin + v_s)^2 / r`, exact `v_s = -v_spin` weightlessness, spinward high-grip banking, directional anti-spin vs spinward asymmetry across `bishop`, `small`, `orbital`, `tuned`, and `great` presets (`bishop > small > orbital > great`), `< 1e-6` relative angular-momentum and kinetic-energy conservation, live `stepCoriolisHop` equivalence, `ts0 = 1e308` / `s = 0` seam wrap, malformed/`NaN`/`-0` rejection, and Rule-9 `@arcward/perfkit` `measureBudget`.

## Checks & Budgets

- `pnpm exec biome check --write --vcs-enabled=false packages/sim/src/coriolis-hops/ packages/sim/src/index.ts`: `0` errors / `0` warnings (`341` files in `@arcward/sim:lint`, `0` fixes).
- `pnpm --filter @arcward/sim run typecheck`: `tsc --noEmit` PASS.
- `pnpm --filter @arcward/sim exec vitest run --project node --repeats 10 src/coriolis-hops/coriolis-hops.test.ts`: `5 passed (5)` (`60 ms`, 10 repeats).
  - Rule-9 `@arcward/perfkit` `measureBudget` (`solveCoriolisHop` + `evaluateCoriolisGravityInto`, `20` calls/round): **`raw=0.0034..0.0037 ms/call`, `norm=0.0034..0.0037 ms/call`** (real budget `<= 0.05 ms`, Rule-9 `10x` cap `0.5 ms`, factor `1.00`).
- `pnpm --filter @arcward/sim run test:node`: `78 passed | 1 skipped (79)` files / `608 passed | 1 skipped (609)` tests (`5.23 s`, pre-existing skip in `src/water/capture.test.ts`).
- Full `pnpm install --frozen-lockfile --prefer-offline && pnpm check` on **`e87a2e4c3`**:
  - **`pnpm check passed on e87a2e4c3 in 11 s`** (`20 s` uncached affected Node/build/lint + `5.5 s` uncached `@arcward/sim:test:browser`):
  - `repo checks`: `17/17` passed
  - `typecheck, lint, Node tests, and build (affected)`: `11/11` tasks passed (`@arcward/sim`, `@arcward/web`, `@arcward/collector`)
  - `browser tests (@arcward/sim)`: **`1 passed (1)` file / `3 passed (3)` tests** (`src/core/worker.browser.test.ts`, `4.23 s`)
- `0` `#8544` IP hits (`IP_CLEAN=0`), `0` banned `Math.*`/`Date`/`performance.now`/`**` code hits.
