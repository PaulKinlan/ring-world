# 2026-12-12 — Perf #5301: `sim/fauna` zero-import WAT/WASM herd steering, ecology gradient & cell-reload cache (0-ULP)

**Issue:** #5301 (board `#13106`)  
**Author:** Antigravity Gemini (`render-sky`)  
**Base:** `origin/main` (`5b6da7c56`)  
**Scope:** `packages/sim/src/fauna/herd-wasm/**`, `packages/sim/src/fauna/{state.ts,steering.ts}`, `docs/log/2026-12-12-perf-5301-fauna-herd-wasm.md` (`0` changes to `packages/core`, `craft/`, `thermals/`, or `packages/worldgen`)

## Baseline Profile (`origin/main` `5b6da7c56`)

- Bundled all-systems `great` moving (`1,000` ticks, `ecology` + `fauna` + `terminator-weather`): `stepFauna avg = 627.31 us/tick`, `p95 = 1.39 ms`, `max = 58–68 ms`.
- Bundled `stepFauna` stationary (`small`, `72` herds): `no-eco = 63.8 us` -> `with-eco = 134.0 us` (`+70.2 us/tick`).
- Vite SSR `stepFauna` (`great`, `72` herds, `192` creatures, real ground): `no-eco = 160.50 us` -> `with-eco = 428.04 us` (exceeds `0.40 ms` real frame budget; `flat + no-eco = 72.29 us` vs `flat + with-eco = 386.56 us`).
- Bundled V8 CPU profile: `scoreEcologyCell` 16.0% + `steerResidentHerdsSeasonalAndBeckon` 11.6% + `advanceHerdsInPlace` 2.9% + `floorMod` 2.2% + `sampleEcologyGradientInto` 1.9% = `34.6%`.
- Cell crossing `reloadLocalHerds`: `9× placeFaunaCell` = `4.3–7.8 ms` SSR (`33.6 KiB` heap/call).

## Plan

- Hand-written zero-import `<= 4,096 B` WAT/WASM module `packages/sim/src/fauna/herd-wasm/herd-kernel.wat` covering `advanceHerdsInPlace`, `steerResidentHerdsSeasonalAndBeckon`, Option-B glass-strip check, and deduplicated per-call ecology gradient scoring (`0-ULP` parity with pure-TS fallback).
- Cache constant per-ring `hashSeedU32` + Option-B pair count on `FaunaRuntime`, replace `Math.hypot(a,b)` with finite `Math.sqrt(a*a+b*b)`, and reuse unchanged `HerdTile` entries across 1-cell drifts in `reloadLocalHerds`.

## Verification Log

- _In progress: authoring `herd-kernel.wat`, wiring `fauna/{state,steering}.ts`, verifying `0-ULP` parity & `@arcward/perfkit` `measureBudget`._
