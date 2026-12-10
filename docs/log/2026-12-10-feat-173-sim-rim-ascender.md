# 2026-12-10 — Rim-Wall Vacuum Sky-Tracks & Spill-Mountain Ascender Physics in `@arcward/sim` (`Refs #173` Mechanic #3)

- **Tool / Model:** Antigravity (`gemini-4-neon-high`), worker `render-trees`
- **Branch:** `antigravity/feat-173-sim-rim-ascender` (from `origin/main` `1bb05aef7`)
- **Scope (`6` files, strictly inside `packages/sim/` + log):**
  - `packages/sim/src/rim-ascender/types.ts`
  - `packages/sim/src/rim-ascender/model.ts`
  - `packages/sim/src/rim-ascender/public.ts`
  - `packages/sim/src/rim-ascender/rim-ascender.test.ts`
  - `packages/sim/src/index.ts` (regenerated via `node tools/check/src/exports-cli.ts --write --mode public --pkg packages/sim`)
  - `docs/log/2026-12-10-feat-173-sim-rim-ascender.md`
  - Zero edits to `packages/core/`, `packages/render/`, `apps/web/`, `README.md`, or `pnpm-lock.yaml`.

## What changed

### 1. Deterministic IEEE-754 Math Primitives (`packages/sim/src/rim-ascender/model.ts`)
- Implemented pure float64 helpers with zero banned transcendental/clock/random APIs (`0` `Math.exp`/`Math.log`/`Math.pow`/`Math.sqrt`/`Math.sin`/`Math.cos`/`**`/`Date`/`performance.now`) and zero `BigInt` allocations on hot paths (portable endian-safe `Int32Array` high-word exponent manipulation):
  - `exactAscenderSqrt`, `exactAscenderHypot2`, `exactAscenderHypot3` (`< 1e-14` relative error across `[1e-290, 1e290]`, overflow-safe at `1e200`).
  - `exactAscenderExp` (Cody-Waite `ln(2)` range reduction + 13-term Horner Taylor series + exact binary64 exponent scaling across `[-745, 709.78]`, `< 1e-12` round-trip error).
  - `exactAscenderLn` (binary64 exponent extraction to `[sqrt(0.5), sqrt(2)]` + 9-term odd series in `(m - 1) / (m + 1)`, `< 1e-12` round-trip error across `[1e-290, 1e200]`).

### 2. Barometric Atmosphere, Magnetic Funicular Climb, Near-Vacuum Sky-Track & Controlled Re-Entry
- **Exponential Barometric Atmosphere & Aero Drag (`evaluateRimAtmosphereInto` / `evaluateRimAtmosphere`):**
  - Grounded in `RingSpec` (`gravityG`, `rimWallHeightM`, `radiusM`, `widthM`, `atmosphere.density`): `H = 8500 / gravityG` (`8.5 km` at `1 g`, `17 km` at `0.5 g`), `rho(h) = rho_0 * exp(-h / H)`, local spin gravity `g(h) = g_0 * (1 - h / r)`, cabin pressurization altitude (`earthRelativeDensity <= 0.65`, `~3.66 km` at `1 g`), and vacuum entry altitude (`earthRelativeDensity < 0.01`, `~39.14 km` at `1 g`).
- **Magnetic Funicular Rim-Wall & Spill-Mountain Climb (`evaluateRimClimbInto` / `solveRimClimbProfile`):**
  - Models vertical rim-wall mag-rails (`trackSinTheta = 1`) and sloped spill-mountain ramps (`0.1 <= trackSinTheta < 1`) on either rim wall (`u = +widthM / 2` north or `-widthM / 2` south).
  - Tracks climb thrust, mechanical/electrical power, aerodynamic drag, maglev eddy resistance, rising Coriolis lateral guideway acceleration (`2 * omega * v_h`), combined passenger felt g-load capped inside `maxComfortG`, exact ramp-corner peak capture (`t = tAccel`), cabin pressurization & vacuum crossing times, and exact segment-displacement gravity work matching the closed-form integral `m * g_0 * dh * (1 - h_avg / r)` (`potentialEnergyRelErr < 1e-3`).
- **Near-Vacuum Sky-Track Launch & Sea-Level Flight Comparison (`solveRimSkyTrackLaunch` / `compareRimVsSeaLevelFlight`):**
  - Models launch acceleration track length, anti-spin weightlessness (`g_eff = (omega * r_eff + v_s)^2 / r_eff`, weightless at `v_s = -omega * r_eff`), exact analytical half-speed ballistic coasting range under quadratic drag `(2 * m * ln(2)) / (rho * CdA)` (capped at `circumferenceM`), drag reduction factor (`> 10,000x` at rim top), and net mission energy (including climb potential + launch KE + residual drag minus regenerative braking recovery) vs sea-level atmospheric flight across `bishop`, `small`, `orbital`, `tuned`, and `great` presets.
- **Controlled Comfort-Limited Re-Entry (`createRimReentryStepState` / `stepRimReentry` / `solveRimReentryProfile`):**
  - Modulates descent rate against a closed-form barometric safe-altitude floor `hFloor` so aerodynamic drag + magnetic retro-braking + vertical Coriolis strictly keep `peakGLoad <= maxComfortG` (verified down to `2.0 g` even on `10 km/s` great-ring re-entry), while recovering magnetic braking & potential energy (`regenEnergyRecoveredJ > 0`) and wrapping `s = 0` & `ts0 = 1e308` cleanly via `offsetRimAscenderPosInPlace`.

## Verification

### Off-GPU verification (pre-`[gpu-lock]`)
- `node tools/check/src/exports-cli.ts --write --mode public --pkg packages/sim`: updated `packages/sim/src/index.ts`
- `pnpm exec biome check --write --vcs-enabled=false packages/sim/src/rim-ascender/ packages/sim/src/index.ts`: PASS (`5` files clean)
- `pnpm --filter @arcward/sim exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/sim exec vitest run --project node --repeats 10 src/rim-ascender/rim-ascender.test.ts`: PASS (`6/6` tests x10 in `109 ms`)
  - Rule-9 `measureBudget` (`full eval+launch+reentry`): **`raw=0.0198–0.0211 ms/call`**, **`norm=0.0120–0.0211 ms/call`** (real budget `<= 0.05 ms/call`, 10x CI cap `0.5 ms/call`, `factor=1.00–1.71`)
- `pnpm --filter @arcward/sim exec vitest run --project node`: PASS (`79 passed | 1 skipped (80)` files / `614 passed | 1 skipped (615)` tests in `6.47 s`, pre-existing `water/capture.test.ts` skip)
- `pnpm check --browser=none --no-shared-browser`: PASS in `26 s` (`17/17` repo checks; `11/11` affected tasks across `@arcward/sim`, `@arcward/web`, `@arcward/collector` lint/typecheck/build/node)
- Hygiene scan: `0` banned math/clock/timer calls in code, `0` `/Users/` paths, `0` `#8544` IP hits.

### Full GPU `pnpm check` (`[gpu-lock]`, `pnpm install --frozen-lockfile --prefer-offline`)
- Merged latest `origin/main` (`ecae27d09`, merge commit `6544b2332`, `0` `.ts` edits beyond Part-1 PASS `040b0e458`).
- **`pnpm check passed on 6544b2332 in 19 s`:**
  - `repo checks`: `17/17` passed in `2.9 s`
  - `typecheck, lint, Node tests, and build (affected)`: `11/11` tasks passed in `8.5 s` (`@arcward/sim` lint `345` clean / typecheck / node `79 passed | 1 skipped (80)` `614 passed | 1 skipped (615)`; `@arcward/web` `262/262` `1498/1498` + `vite build`; `@arcward/collector` `34/34` `278/278` + dry-run build)
  - `browser tests (@arcward/sim)`: `1 passed (1)` file / `3 passed (3)` tests (`src/core/worker.browser.test.ts`) in `3.31 s`
- Final log commit re-verified with `pnpm check` before push.
