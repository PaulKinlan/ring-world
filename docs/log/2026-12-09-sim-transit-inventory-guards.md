# Session Log: Audit & Hardening of `@arcward/sim` `transit/` & `inventory/` (#4726)

**Tool / Model:** `[antigravity gemini-flash-next]`
**Assignment:** Swarm `#4726` item 1 (`@player-controller`)
**Date:** 2026-12-09

## Audit & Profiling Scope

Profiled both `packages/sim/src/transit/kinematics.ts` (`316` LOC) and `packages/sim/src/inventory/pack.ts` (`409` LOC) off-GPU on `origin/main` (`e47a19a4`) via Vite SSR (`presets.great`, `N = 20,000–100,000` calls after warmup):

| Module / Function | Measured Throughput | Bottleneck / Dependency |
| --- | --- | --- |
| `transit/kinematics`: `sampleCompressedRidePose` | `308.4 ns/call` (`0.308 us`) | Tiny scalar float64 lerp / wrapPos |
| `transit/kinematics`: `computePhysicalCarriageSpeedMps` | `29.2 ns/call` (`0.029 us`) | ~15 scalar ops |
| `transit/kinematics`: `effectiveGravityG` | `25.7 ns/call` (`0.026 us`) | ~10 scalar ops |
| `transit/kinematics`: `sampleShadowFlickerInto` | `1,071.3 ns/call` (`1.071 us`) | 3 external `@arcward/light` `lightAtInto()` calls |
| `transit/state`: `stepTransit` full active ride tick | `3,857 ns/tick` (`3.86 us`, budget `200 us`) | Already `52x` under real frame budget |
| `inventory/pack`: `syncRecipeStatusList` | `201.3 ns/call` (`0.201 us`) | 8 JS recipe checks over `<= 16` string-ID slots |
| `inventory/pack`: `grantPackItem + craftPackRecipe` | `350.0 ns/call` (`0.350 us`) | JS `Map`/`Array` object CRUD |
| `inventory/system`: `inventorySystem.tick` | `202.3 ns/tick` (`0.202 us`, budget `150 us`) | Already `>700x` under real frame budget |

Because both modules already run at `~0.03–1.07 us/call` (`~20x–100x` under the `20 us` threshold, `pack.ts` is string/object CRUD, and `sampleShadowFlickerInto` calls external `@arcward/light` TS), adding WASM FFI kernels would not yield meaningful frame-time savings. Per `#4726`, audited and hardened `packages/sim/src/{transit,inventory}/` edge cases and added regression + deterministic fuzz suites.

## Bugs Found & Fixed

### `packages/sim/src/transit/` (`kinematics.ts`, `source.ts`, `state.ts`, `transit.test.ts`)

- **`sampleCompressedRidePose` extreme `ts0` `NaN` & Great-Ring precision:** `fromPos.ts0 = 1e308` overflowed `absS(scratchFromPos)` (`1e308 * 64 = Infinity -> curAbsS = floorMod(Infinity, C) = NaN`), producing `outPos.s = NaN` and bypassing `wrapPos`. Normalized `fromPos`/`toPos` into two reusable scratch `RingPos` copies via `wrapPos` BEFORE calling `deltaPosS`, advanced `outPos` tile-locally (`scratchFromPos.ts0`, `scratchFromPos.s + ds * ease` -> `wrapPos`) so `ts0` at `14,999,999,999` keeps sub-tile precision, added overflow-safe `lerp()`, and guarded non-finite `dhDeriv` (`-Infinity * 0` -> `NaN` pitch).
- **`computeTransitDirection` & `wrapAndDeltaS`:** Wrapped scratch positions before calling `deltaPosS` across `horizontalAnd3dDistM`, `posMovedExternally`, `stepTransit` (`distFromAnchor`, `dsHop`), and `startTransitRide` (`initYaw`, `startEye`) so extreme finite `ts0 = ±1e308` stays finite everywhere.
- **`computePhysicalCarriageSpeedMps` / `transitSpinOmegaRadS` / `effectiveGravityG`:** Guarded non-finite `omega` on subnormal `radiusM = 1e-308` / huge `spinMps`, non-finite `effectiveGravityG`, and `spinSpeed = Infinity` on `heightM = -1e308` (previously `-spinSpeed * ramp = -Infinity * 0 = NaN` at `frac = 0` or `1`).
- **`sampleShadowFlickerInto`:** Guarded corrupt `ring.light.plates.count` (`NaN`, `0`, `<= 0`, `Infinity` previously produced `probeSpanM = NaN` or division by zero) and `0 * Infinity = NaN` in `gradTransitionsPerS` when `totalVisualSpeed` overflows, keeping `epilepsySafeClamped`, `flickerHz`, and `safePulseGain` finite and consistent.
- **`state.ts` & `source.ts`:** Cleared stale `rt.nearestStation`/`rt.nearestDistanceM` in `setTransitNetworkSource`; validated `stationsNear()` arrays and finite station coords/IDs in `discoverNearbyStations`; clamped `eyeHeightM >= 0` in `startTransitRide`; fixed premature arrival at `elapsedS = 0` on micro-durations (`< 1e-9 s`) via `Math.min(1e-9, totalDurationS * 1e-6)`; bounded `importTransitSnapshot` arrays (`MAX_SNAPSHOT_IMPORT_ITEMS = 65_536`); guarded non-finite `centre` / `radiusM <= 0` / blank IDs in `WORLDGEN_TRANSIT_SOURCE`.

### `packages/sim/src/inventory/` (`pack.ts`, `system.ts`, `inventory.test.ts`)

- **`grantPackItem` `NaN` slot corruption & stale weight bypass:** When `pack.maxWeightKg` or `pack.maxSlots` was `NaN`/`<= 0`, `Math.floor((NaN - w) / kg) = NaN` passed `if (add <= 0)` (`NaN <= 0 === false`) and corrupted `slot.count = NaN`. Guarded `safeMaxSlots`/`safeMaxWeightKg`, checked `!(add > 0)` fail-closed, and called `recomputePackWeight(pack)` upfront so stale `pack.weightKg = 0` can never bypass weight caps.
- **`recomputePackWeight`, `countPackItem`, `removePackItem`, `dropPackSlot`, `consumePackItem`:** Sanitized non-finite/negative slot counts and `unitWeightKg` so corrupt slots cannot poison `pack.weightKg = NaN` or break `craftPackRecipe`'s `have < req.count` check; `dropPackSlot`/`consumePackItem` fail closed on non-positive/`NaN` slot counts.
- **`craftPackRecipe`, `syncRecipeStatusList`, `importInventorySnapshot`, `system.ts`:** Enforced `safeMaxSlots`/`safeMaxWeightKg` against `NaN` comparisons; rebuilt `syncRecipeStatusList` if `out.length !== INVENTORY_RECIPES.length`; bounded malformed `importInventorySnapshot` `slots` scans (`Math.min(s.slots.length, Math.min(16_384, Math.max(256, safeMaxSlots(pack) * 8)))`); saturated `craftedCount`, `harvestedCount`, and `salvagedCount` at `Number.MAX_SAFE_INTEGER`.

## Verification (Post-Final-Edit on `b0db6b7a`)

- `npx biome check --write` + `npx biome check` across all `7` edited sim TS/test files: PASS (`0` errors, `0` warnings).
- `pnpm --filter @arcward/sim test` (Node + Chromium): PASS (`47 passed | 1 skipped (48)` test files, `386 passed | 1 skipped (387)` tests in `12.81s`, pre-existing skip in `src/water/capture.test.ts`; `[sim-transit]` `dormantTick=0.000117 ms/tick`, `activeRideTick=0.003922 ms/tick`; `[sim-inventory]` `tick=0.00023 ms/call`).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm exec turbo run typecheck lint --affected`: PASS (`14/14` packages).
- `pnpm --filter @arcward/web run build`: PASS (`built in 632ms`).
