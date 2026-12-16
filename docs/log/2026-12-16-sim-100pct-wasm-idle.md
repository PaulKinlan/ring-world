# 2026-12-16: 100% Idle WASM Linear-Memory Disposal Across `@arcward/sim` (#6827)

## Summary

Completed `1,000 ms` `.unref?.()` idle WASM instance disposal (`Refs #5376, #5374`, `Closes #6827`) across the remaining 6 `@arcward/sim` WASM loaders so `23/23` (`100%`) `@arcward/sim` WASM kernels release linear memory after idle windows while retaining compiled `WebAssembly.Module` instances for instant, zero-recompile re-entry.

## Changes

- **Zero-`Date.now()` dirty-flag idle controller (`1,000 ms` `.unref?.()`)** wired into:
  - `packages/sim/src/atlas/wasm/{decode.ts,runtime.ts}`: `ATLAS_WASM_IDLE_MS`, `disposeAtlasWasmInstance()`, `getAtlasWasmMemoryBytes()`, clearing `cachedOwner`/`cachedVersion` so fresh linear memory resyncs cleanly.
  - `packages/sim/src/digging/wasm/index.ts`: `DIG_SDF_WASM_IDLE_MS`, `disposeDigSdfWasmInstance()`, `getDigSdfWasmMemoryBytes()`, `resetDigSdfWasmCacheForTest()`.
  - `packages/sim/src/fauna/herd-wasm/{eco-cache.ts,runtime.ts}`: `FAUNA_HERD_WASM_IDLE_MS`, `disposeFaunaHerdWasmInstance()`, `getFaunaHerdWasmMemoryBytes()`, `resetFaunaHerdWasmCacheForTest()`, invoking `activeHerdEvictor` before dropping `cachedKernel` to flush deferred `herdsInWasm` state and keeping a single persistent evictor wrapper in `wasm-residency.ts`.
  - `packages/sim/src/fauna/wasm/{layout.ts,index.ts}`: `FAUNA_STEERING_WASM_IDLE_MS`, `disposeFaunaSteeringWasmInstance()`, `getFaunaSteeringWasmMemoryBytes()`, `resetFaunaSteeringWasmCacheForTest()`, flushing `activeCreatureEvictor` before disposal and registering one persistent evictor wrapper.
  - `packages/sim/src/presence/wasm/index.ts`: `PRESENCE_WASM_IDLE_MS`, `disposePresenceWasmInstance()`, `getPresenceWasmMemoryBytes()`, `resetPresenceWasmCacheForTest()` (releasing up to 16 MiB grown linear memory to `0 B` idle).
  - `packages/sim/src/thermals/wasm/{idle.ts,index.ts}`: `THERMALS_WASM_IDLE_MS`, `disposeThermalsWasmInstance()`, `getThermalsWasmMemoryBytes()`, `resetThermalsWasmCacheForTest()`, clearing `residentListRef`, `residentListGen`, and `residentListLen` on dispose so cached column arrays repack cleanly.
- Extracted helper utilities into each module's existing helper/idle files so every modified source file remains strictly `<= 600` LOC.
- Added fake-timer unit tests in all 6 module test suites verifying `1,000 ms` idle expiry, retained `WebAssembly.Module` (no recompile on warm resume), manual timer cancellation, cache/residency reset correctness, and bit-exact continuation.

## Verification

- Stage-1 targeted Node Vitest (`7` test files, `41` tests including `lazy.test.ts` and all 6 module WASM suites): passed.
  - `sim/atlas`: 512-feature scan `0.511 us` vs TS `3.257 us` (`6.37x`), `stepAtlas` `0.531 us` vs TS `1.428 us` (`2.69x`), `snapFeaturesOnRayBatch` `1.627 us` vs TS `4.666 us` (`2.87x`).
  - `sim/digging`: `rayAabb(1024)` TS->SIMD `4.53us -> 0.55us` (`8.24x`), `chunkSdf(1024)` TS->SIMD `9.36us -> 2.03us` (`4.61x`).
  - `sim/fauna/herd-wasm`: `stepFauna(great+ecology)` WASM `0.0130 ms/tick` vs TS `0.0193 ms/tick` (`1.48x`).
  - `sim/fauna/wasm`: `stepCreatures(192)` WASM `0.0239 ms/tick` vs TS `0.0400 ms/tick` (`1.67x`).
  - `sim/presence`: `batchOffsetsAndChords(2048)` WASM `0.0167 ms` vs TS `0.0248 ms` (`1.49x`), `projectAndPartitionGroups(2048)` WASM `0.0213 ms` vs TS `0.0221 ms` (`1.04x`).
  - `sim/thermals`: `scanRim24km` WASM `2.07 us` vs TS `5.07 us` (`2.45x`), `113-col field` WASM `1.11 us` vs TS `6.36 us` (`5.74x`).
- Workspace Stage-1 check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none`): verified on HEAD before opening Draft PR.
