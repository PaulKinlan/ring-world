# 2026-12-09 — Harden `@arcward/sim` presence, transit, and weather-terminator boundaries

- **Agent:** `[antigravity gemini-4-neon]` (swarm worker `@water-border`)
- **Branch:** `antigravity/fix-sim-presence-transit-terminator-guards`
- **Scope:** `packages/sim/src/{presence/{cluster,demo-feed,wasm/index,presence.test},transit/{kinematics,state,transit.test},weather-terminator/{field,state,weather-terminator.test}}.ts` (zero `.wat`/`.wasm` binary edits)

## What changed

1. **`packages/sim/src/presence/{cluster,demo-feed,wasm/index}.ts`**
   - Guarded nullish `spec`, `viewerPos`, `targetPos`, `heartbeats`, `options`, and TypedArrays across `ringPosFromNorm()`, `angularOffsetAndChordM()`, `batchAngularOffsetsAndChords()`, and `clusterPresenceBeacons()`, plus subnormal `circumferenceM` (`tiles <= 0` preventing `floorMod(..., 0) = NaN`).
   - Guarded nullish `spec`, non-string `ringKey`, explicit `null` `opts`, and non-function subscribers in `createDemoPresenceFeed()`, and isolated throwing listeners during `subscribe()` / `notify()` so one faulty subscriber never breaks others or drops its unsubscribe handle.
   - Added TypedArray/bounds validation, post-call `refreshViews()`, output count clamping, and `try/catch` WASM-to-TS fallback in `batchOffsetsAndChordsWasm()` and `projectAndPartitionGroupsWasm()`.

2. **`packages/sim/src/transit/{kinematics,state}.ts`**
   - Guarded nullish `ring`, `fromPos`, `toPos`, `outPos`, `outLook`, `out`, and `ring.light` across all kinematics helpers.
   - Prevented `effectiveGravityG()` overflow (`vTotal * vTotal / denom`) on extreme speeds and fixed `sampleCompressedRidePose()` `absS(scratchFromPos)` overflow on extreme `fromPos.ts0 = 1e307` via component-wise modulo `tiles` wrap.
   - Guarded non-finite / non-positive `ring.light.plates.count` (previously produced `NaN` `probeSpanM`) and isolated `lightAtInto`/`dayFractionAt` throws in `sampleShadowFlickerInto()`.
   - Guarded nullish `world`/`world.flags` in `transitEnabled()`, isolated throwing `rt.source.{stationById,stationsNear,findTransitRoute}()` calls and non-array/malformed station items, guarded explicit `null` `opts` in `startTransitRide()`, and rejected `Array.isArray(snapshot)` in `importTransitSnapshot()`.

3. **`packages/sim/src/weather-terminator/{field,state}.ts`**
   - Guarded nullish `spec`, `spec.light`, `spec.light.plates`, `spec.light.artificial`, `opts.tuning`, and `out`, and isolated `lightAtInto`/`dayFractionAt`/`dayLengthS`/`duskDurationS` throws in `evaluateTerminatorMicroclimateInto()`.
   - Switched climate refresh distance check from `ds * ds + du * du` to overflow-safe `Math.hypot(ds, du)`, guarded nullish `world`/`world.flags`/`world.view`/`world.clock`, and isolated throwing `climateProvider`/`climateInto`/`ground.heightAt`/`obs.event` calls in `stepTerminatorWeather()`.

## Verification

- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/sim typecheck` — PASS (`0` errors).
- `pnpm exec biome check packages/sim/src/presence packages/sim/src/transit packages/sim/src/weather-terminator` — PASS (`20` files, `0` issues).
- `pnpm --filter @arcward/sim exec vitest run --project node src/presence/presence.test.ts src/presence/wasm/wasm.test.ts src/transit/transit.test.ts src/weather-terminator/weather-terminator.test.ts` — **4/4 files, 31/31 tests PASS** (`4.46 s`):
  - `clusterPresenceBeacons(256)`: `0.0092 ms/call` (budget `0.050 ms`)
  - `sim-transit`: `dormantTick = 0.000085 ms/tick`, `activeRideTick = 0.004763 ms/tick` (budgets `< 0.005 ms` / `< 0.2 ms`)
  - `terminator-weather`: `evaluate = 4.50 us/call`, `idle = 0.035 us/tick`, `active = 2.75 us/tick` (budgets `20 us` / `5 us` / `20 us`)
  - `sim/presence/wasm/wasm.test.ts`: **4/4 PASS** (WASM parity bit-exact)
