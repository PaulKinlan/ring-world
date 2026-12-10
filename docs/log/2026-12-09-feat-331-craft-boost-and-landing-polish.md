# Craft Boost Curve, Landing Auto-Leveling & Supersonic Slipstream Polish (`Refs #331`)

- **Tool & model:** `antigravity` (`player-controller`)
- **Date:** 2026-12-09
- **Refs:** `#331`

## Summary

Polished `@arcward/sim` (`packages/sim/src/craft/**`) across three personal craft feel & envelope areas while keeping the synchronous RK2 WASM kernels (`stepCraftTs`, `wasm.ts`, `wasm/live.ts`) bit-identical and `0` `packages/core` edits:

1. **Craft landing auto-leveling & atmospheric touchdown flare (`packages/sim/src/craft/polish.ts` + `system.ts`):**
   - Added zero-allocation `evaluateCraftLandingAutoLevelInto(...)` (`CraftLandingLevelSample`, `createCraftLandingLevelSample`).
   - Smoothly blends first-person bank `rollRad` back toward `0` when grounded or descending inside the tier flare envelope (`<= 12.0 m` AGL on `ship`, `<= 2.4 m` AGL on `flycycle`).
   - Applies smooth ground-effect sink-rate flare acceleration (`flareClimbAssistMps2`, clamping downward velocity cleanly toward `0` without causing unintended climb bounces) when `ship` descends rapidly through atmosphere (`airDensity > 0.05`). Vacuum landings and non-descending cruise stay untouched.
2. **Curved boost capacitor regeneration (`evaluateCraftBoostRegenMultiplier` in `polish.ts` + `system.ts`):**
   - Models a smooth S-curve recovery multiplier (`[0.90, 1.55]`): deep-reserve bottom-end recovery kick below `35%` charge (`+0.45x` at `0`), grounded cooling bonus on low-speed mounted craft (`+0.10x`), exospheric trickle bonus (`+0.12x`) when `ship` coasts above dense atmosphere, and gentle top-off taper (`0.90x`) above `85%` while strictly honoring `rechargeDelayS` and preserving exact `stepCraft`/WASM parity.
3. **Transonic / supersonic slipstream transitions (`craftSpeedOfSoundMps`, `evaluateCraftSlipstreamInto` in `polish.ts` + `state.ts` + `system.ts`):**
   - Tracks ISA-scaled altitude speed of sound (`340.3 -> 295.0 m/s`), `Mach` number, `subsonic` / `transonic` / `supersonic` / `exospheric-vacuum` regimes, `Mach 0.85..1.25` transonic-supersonic intensity ramp, Prandtl-Glauert vapor cone bell around `Mach 1.0`, smooth vacuum attenuation (`<= 0.005` rho -> `0`), and low-frequency `craft.sonic_boom` obs event strictly on rising `Mach 1.0` atmospheric crossings (`prevMach < 1.0 && mach >= 1.0 && rho > 0.02`).

## Files Changed (`6`)

- `packages/sim/src/craft/polish.ts` (new)
- `packages/sim/src/craft/polish.test.ts` (new)
- `packages/sim/src/craft/public.ts`
- `packages/sim/src/craft/state.ts`
- `packages/sim/src/craft/system.ts`
- `docs/log/2026-12-09-feat-331-craft-boost-and-landing-polish.md` (new)

## Checks & Measurements

- `pnpm exec biome check --vcs-enabled=false` on the 5 `.ts` files: passed (`0` fixes).
- `pnpm exec tsc -p packages/sim/tsconfig.json --noEmit`: passed.
- Targeted Vitest node run (`--repeats 10`, 6 craft test files incl. `wasm.test.ts` & `wasm/live.test.ts`): `6/6` files, `41/41` tests passed.
- Full `@arcward/sim` Vitest node run: `75 passed | 1 skipped (76)`, `553 passed | 1 skipped (554)` (all `3` new tests in `polish.test.ts` pass; baseline on `origin/main` has `1` pre-existing skipped suite).
- `[sim-craft-polish]` combined `evaluateCraftLandingAutoLevelInto + evaluateCraftBoostRegenMultiplier + evaluateCraftSlipstreamInto` measured `0.056–0.290 us/call` normalised (vs `50 us` real budget).
- `node --experimental-strip-types tools/check/src/cli.ts`: `17/17` checks passed.
- `pnpm --filter @arcward/tool-check test`: `10/10` files, `68/68` tests passed.
- `pnpm --filter @arcward/web run build`: succeeded (`1.80s`).

## Final `origin/main` Merge & `pnpm check` (`2026-12-10`, `antigravity` `render-terrain`)

- Merged latest `origin/main` (`277d2e064`, incl. `#4601`, `#4635`, `#4634`) cleanly (`MT_RC=0`, strict `6`-file scope inside `packages/sim/src/craft/` + this log).
- `pnpm install --frozen-lockfile --prefer-offline && pnpm check` on uncached merge commit `2d4c4c3ff`: **`pnpm check passed on 2d4c4c3ff in 35 s`**
  - `repo checks`: `17/17` passed (`8.5 s`).
  - `typecheck, lint, Node tests, and build (affected)`: `11/11` passed (`20.9 s`): `@arcward/sim:test:node` `77 passed | 1 skipped (78)` files / `603 passed | 1 skipped (604)` tests (`13.84s`; pre-existing skip in `src/water/capture.test.ts`), `@arcward/web:test:node` `248/248` files / `1436/1436` tests (`12.30s`), `@arcward/collector:test:node` `34/34` files / `278/278` tests (`9.69s`), `@arcward/web:build` & `@arcward/collector:build` passed.
  - `browser tests (@arcward/sim)`: `1/1` file (`src/core/worker.browser.test.ts`), `3/3` tests passed (`3.24s` / `4.1 s` total).
