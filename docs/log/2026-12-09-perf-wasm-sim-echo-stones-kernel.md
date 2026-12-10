# WebAssembly Spatial Proximity & Acoustic Resonance Kernel for `packages/sim/src/echo-stones`

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-flash-next]` (`ui-craft`)
- **Branch:** `antigravity/perf-wasm-sim-echo-stones-kernel`
- **Base:** `origin/main` (`0d5dcfc2`)

## Summary

Implemented a zero-import, single-page (`65,536 B`, `0` `memory.grow`) hand-written WebAssembly kernel (`1,829 B <= 4,096 B`) for `packages/sim/src/echo-stones`, accelerating cached nearby stone proximity/weathering queries (`RingEchoStoneLog.queryNearby`) and batched acoustic resonance, hum proximity, and stereo-panning scans (`scanEchoStonesResonanceBatch`).

### Files Added / Modified
- `packages/sim/src/echo-stones/wasm/echo-stones-kernel.wat` — Hand-written float64 WAT kernel (`1,829 B <= 4,096 B`, `0` imports, static 1-page memory):
  - `$fmod_pos` (fast paths + Veltkamp 27-bit split `twoProd`) & `$delta_pos_s` matching `@arcward/core` `deltaPosS` at 0-ULP parity across `s = 0` wrap seams.
  - `$hypot2` / `$hypot3` overflow-safe Euclidean norms.
  - `scan_nearby`: visibility radius filter, overflow-safe 3D distance, and `[0, 1]` patina across up to `512` stones.
  - `scan_resonance`: proximity attenuation, inner hum boost, weathering mellowing, and `-0 -> +0` canonicalized stereo pan across up to `512` stones per chunk.
- `packages/sim/src/echo-stones/wasm/echo-stones-kernel.wasm` & `bytes.ts` — Compiled binary (`1,829 B`) and base64 payload.
- `packages/sim/src/echo-stones/wasm/build.ts` — `wat2wasm` compiler and `--check` verifier with fallback binary+TS sync verification when `wat2wasm` is absent.
- `packages/sim/src/echo-stones/wasm/runtime.ts` — Pure-JS `B64_LUT` decoder (`0` `atob` / `Buffer`), cached `(owner, version)` SoA buffer sync, stateless multi-chunk `scanEchoStonesResonanceBatch`, and transparent pure-TS fallback (`WebAssembly === undefined`, throwing `Module`, or mid-stream toggle).
- `packages/sim/src/echo-stones/log.ts` — Cached SoA spatial buffer invalidated on `applyPlace`, `applyRemove`, and `importSnapshot`, backing `queryNearby`.
- `packages/sim/src/echo-stones/wasm.test.ts` — Binary invariant checks, 700-element multi-chunk 0-ULP `Object.is` parity checks, fallback tests, and Rule-9 `10x` `measureBudget` benchmarks.

## Measurements (`measureBudget`)

- `echo-stones-kernel.wasm`: **1,829 bytes** (`<= 4,096 B`), `0` imports, static 1-page (`65,536 B`, `grow(1)` throws).
- `scanEchoStonesResonanceBatch` (512 stones x 100 calls):
  - WASM: **0.838 ms** (TS fallback: **1.519 ms**, **1.81x speedup**, Rule-9 budget cap `30 ms`).
- `RingEchoStoneLog.queryNearby` (24 stones x 200 queries, cached SoA):
  - WASM: **0.266 ms** (TS fallback: **0.488 ms**, **1.84x speedup**, Rule-9 budget cap `20 ms`).

## Verification

- `node packages/sim/src/echo-stones/wasm/build.ts --check`: PASS (`1,829 B <= 4,096 B`)
- `pnpm exec biome check` (5 TS files): PASS (`0` fixes)
- `pnpm --filter @arcward/sim exec tsc --noEmit`: 0 errors
- `pnpm --filter @arcward/sim exec vitest run --project node` (run below)
- `node tools/check/src/cli.ts`: 17/17 PASS
- `pnpm --filter @arcward/web build`: PASS
- Diff IP scan: `IP_CLEAN`
