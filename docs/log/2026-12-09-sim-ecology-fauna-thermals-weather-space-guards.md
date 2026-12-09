# 2026-12-09 Defensive Hardening & Deterministic Fuzz Audit (`sim/{ecology,fauna,thermals,weather-terminator,system-space}`)

- **Agent / Model:** `[antigravity gemini-flash-next]` (`player-controller`)
- **Branch:** `antigravity/fix-sim-ecology-fauna-thermals-weather-space-guards`

## Scope & Files Modified

- `packages/sim/src/ecology/{state,wasm/index,ecology.test}.ts`
- `packages/sim/src/fauna/{state,steering,wasm/index,fauna.test}.ts`
- `packages/sim/src/thermals/{field,glide,system,wasm/index,thermals.test}.ts`
- `packages/sim/src/weather-terminator/{field,state,weather-terminator.test}.ts`
- `packages/sim/src/system-space/{orbit,ports,state,system,wasm/index,system-space.test}.ts`
- `docs/log/2026-12-09-sim-ecology-fauna-thermals-weather-space-guards.md`

## Findings & Concrete Fixes

1. **Massive `ts0` overflow before modular ring wrap (`1e307+` -> `NaN`):**
   - `ecology/state.ts` (`resolveNormS`): wrapped `pos.ts0` modulo `circumferenceM / TILE_BASE_M` and `floorMod(pos.s, circumferenceM)` prior to `TILE_BASE_M` scaling, preventing `ts0 * 64` overflow to `Infinity -> NaN`.
   - `thermals/field.ts` (`collectThermalColumns`, `evaluateThermalField`, `wrapTileAbsS`): unified `writeWrappedPos` / `wrapTileAbsS` modulo `tilesPerRing` ahead of both WASM kernels (`appendRimCascadesWasm`, `evalThermalColumnsWasm`) and pure-TS paths, fixing `collectThermalColumns` dropping/mis-binning rim cascades at `pos.ts0 = 1e308`.
   - `thermals/system.ts`: normalized scratch `view.prev` vs `view.pos` via `wrapPos` before `deltaPosS` in `posChangedExternally` so wrapped integer aliases do not false-trigger teleport glider aborts.
   - `fauna/state.ts` & `fauna/steering.ts`: wrapped `originPos` / `view.pos` / `playerPos` via `wrapPosModRing` / `writeNormalizedTileS` modulo `tilesAround(0, circumferenceM)` before calling `lightAtInto`, `deltaPosS`, `stepCreaturesInPlace`, or WAT/WASM linear-memory steering (`1e307 * 64 -> Infinity` in WAT).
   - `system-space/orbit.ts`, `ports.ts`, `state.ts`, `system.ts`: wrapped `ts0` modulo `circumferenceM / TILE_BASE_M` before `TILE_BASE_M` product in `ringPosToStarPosVelInto`, `nearestRimPortInto`, `beginRimLaunch`, `updateGuidanceAndTrajectory`, and `tickWithWasm`, eliminating `fromAbsS` / `deltaPosS` overflow and `Infinity` inputs to WAT.
   - `weather-terminator/state.ts`: preserved the existing `#1774` contract (`ts0 = 1e307` -> `rawAbsSM` non-finite resets sample to `'none'` without invoking `climateProvider`), while sanitizing non-finite mutated `climateProvider` / `worldgen` `climate.{wetness,tempC,rainMm}` fields cleanly.

2. **`NaN` bypass & out-of-range indexing bugs:**
   - `system-space/state.ts`: replaced `distM > SYSTEM_SPACE_LAUNCH_ENGAGE_RANGE_M` with `!(distM <= SYSTEM_SPACE_LAUNCH_ENGAGE_RANGE_M)` and explicit `isFiniteRingPos(world.view.pos)` + `typeof portId === 'string'` + `typeof targetRingName === 'string'` checks so `NaN` coordinates can no longer slip past `beginRimLaunch({ portId })` or `requestInterRingJump`.
   - `system-space/ports.ts` & `state.ts` & `system.ts`: added `isValidRingSpec` / finite dimension checks so degenerate rings (`circumferenceM <= 0`, `widthM <= 0`, `radiusM <= 0`, `NaN`) return `[]` / `'no-ring'` and cleanly reset state instead of throwing `fromAbsS` `RangeError` or caching `NaN` ports.
   - `fauna/steering.ts` & `fauna/wasm/index.ts`: clamped out-of-range `buf.herdIndex[i]` (`>= herds.count`) in both JS (`computeSteeringForcesTs` and `stepCreaturesInternal` ground lookup) and WASM linear-memory copy (previously read `herds.baseH[999] -> undefined -> NaN`), added `NaN` guards on `herds.{headingRad,anchorTs0,anchorS,anchorU}`, `wrapAnglePi`, `playerSpeedMps`, `sunDotUp`, `halfWidthM`, and bounded `safeDt` + WASM output finiteness.
   - `thermals/field.ts` & `glide.ts`: sanitized `NaN` `ThermalTuning` fields including `minTotalLiftMps`, `maxTotalLiftMps`, and `spireEmAssistFloor` in `evaluateThermalField`, guarded sparse `null`/`undefined` feature holes and `null`/`undefined` returns from `Ground.sweepCapsule`.

3. **Degenerate `RingSpec.light` / `star` sub-configs & WASM bounds / `atob`-free parity:**
   - `fauna/state.ts`, `thermals/field.ts`, `weather-terminator/field.ts`: added `hasValidLightConfig(spec.light)` checks ahead of `@arcward/light` (`dayLengthS`, `lightAtInto`) so partial light descriptors missing `.plates`, `.orbit`, or `.artificial` fail safe instead of throwing `TypeError`.
   - `system-space/orbit.ts`, `state.ts`, `wasm/index.ts`: guarded optional `ring.star` (`luminositySun` clamped `<= 1e12` preventing `orbitDistM = Infinity`, `angularRadiusRad`, `colorRGB`) and `ring.light` sub-configs, bounded orbital `dtS = 1e308` (`MAX_STEP_DT_S = 1e12`, `MAX_STAR_POS_M = 1e20`, `MAX_STAR_VEL_MPS = 1e12`) in both TS and WASM paths, clamped WASM `trajCount`, and added `try/catch` TS fallback in `tickWithWasm`.
   - `ecology/wasm/index.ts`: added pure-JS `atob`-free base64 fallback, non-positive / `NaN` dimension guards in `createBatchSampleSummaryOutput`, buffer length & finite coord sanitization in `sampleAndSummarizeBatch`, fixed negative `startCol` modulo wrapping and `sliceCols > cols` clamping in `stepDispersalAndMetrics`, and added `try/catch` TS fallback.

4. **Deterministic Seeded Fuzz & Regression Coverage (`0` raw `performance.now()`):**
   - Added deterministic 64-trial fuzz suites and targeted regressions across all five existing `*.test.ts` suites (`ecology.test.ts`, `fauna.test.ts`, `thermals.test.ts`, `weather-terminator.test.ts`, `system-space.test.ts`).

## Verification (Post-Final Edit)

- `npx biome check packages/sim/src/ecology packages/sim/src/fauna packages/sim/src/thermals packages/sim/src/weather-terminator packages/sim/src/system-space`: `43` files checked, `0` issues.
- `pnpm --filter @arcward/sim test`: **`47 passed | 1 skipped (48)`** test files, **`389 passed | 1 skipped (390)`** tests (`12.39s`, Node + Chromium browser worker tests).
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`.
- `pnpm exec turbo run typecheck lint --affected`: **`22 successful, 22 total`** (`1.131s`).
- `pnpm --filter @arcward/web run build`: `766 modules transformed`, built in **`956ms`**.
