# WebAssembly Spatial Proximity & Visibility Kernel for `packages/sim/src/cairns`

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon-high]` (`ui-craft`)
- **Branch:** `antigravity/perf-wasm-sim-cairns-kernel`
- **Base:** `origin/main` (`7e30ef12`)

## Summary

Implemented a zero-import, single-page (`65,536 B`, `0` `memory.grow`) hand-written WebAssembly kernel (`1,307 B <= 4,096 B`) for `packages/sim/src/cairns` accelerating both the 60 Hz per-tick proximity auto-recharge scan (`stepCairns` -> `RingCairnLog.rechargeNearby`) and visibility/distance/weathering-patina queries (`RingCairnLog.queryVisible`), plus stateless multi-chunk batch entry points (`scanCairnRechargeBatch`, `scanCairnVisibleBatch`).

### Files Added / Modified
- `packages/sim/src/cairns/wasm/cairns-kernel.wat` — Hand-written WAT module implementing:
  - `$fmod_pos`: exact IEEE-754 truncated remainder with zero-mul/div fast paths for `|x| < y` and `|x| < 2y` and a Veltkamp 27-bit split `twoProd` reduction loop for arbitrary coordinates.
  - `$delta_pos_s`: 0-ULP bit-exact match with `@arcward/core` `deltaPosS` across the `s = 0` seam.
  - `scan_recharge`: 60 Hz proximity scan with age check, early `du`/`dh` squared-distance reject, and exact 3D squared distance check.
  - `scan_visible`: per-kind visibility range filter (`20 km` trail / `500 km` beacon), overflow-safe scaled 3D Euclidean norm (`hypot3`), and deterministic weathering patina in `[0, 1]`.
- `packages/sim/src/cairns/wasm/cairns-kernel.wasm` — Compiled binary (`1,307 B <= 4,096 B`, `0` imports, static `(memory 1 1)`).
- `packages/sim/src/cairns/wasm/build.ts` — `wat2wasm` build + `--check` verifier with `resolveWat2Wasm() !== null` fallback verification when `wat2wasm` is absent on CI runners.
- `packages/sim/src/cairns/wasm/bytes.ts` — Generated base64 payload for synchronous main-thread/worker compilation.
- `packages/sim/src/cairns/wasm/runtime.ts` — Pure-JS `B64_LUT` decoder (`0` `atob` / `Buffer`), cached SoA buffer sync keyed by `(owner, version)`, stateless multi-chunk batch helpers, and bit-exact pure-TS fallback (`WebAssembly === undefined`, throwing `Module`, or mid-stream `setCairnsWasmEnabled(false)`).
- `packages/sim/src/cairns/log.ts` & `packages/sim/src/cairns/state.ts` — Lazily synced dense SoA cache on `RingCairnLog` invalidated on `applyPlace` / `applyRemove` / `applyRecharge` / `importSnapshot`, wired into `stepCairns` (`rechargeNearby`) and `queryVisible`.
- `packages/sim/src/cairns/wasm.test.ts` — Binary invariant checks, 700-element multi-chunk 0-ULP `Object.is` parity checks, fallback & mid-stream toggle tests, and Rule-9 `10x` `measureBudget` benchmarks.

## Measurements (`measureBudget`)

- `cairns-kernel.wasm`: **1,307 bytes** (`<= 4,096 B` synchronous cap), `0` imports, static 1-page (`65,536 B`, `grow(1)` throws).
- `stepCairns` (80 cairns x 1,000 ticks, cached SoA):
  - WASM: **0.480–0.482 ms** (`0.48 us/tick`, real budget `50 us/tick` -> >100x headroom)
  - Pure-TS fallback: **1.722–1.853 ms** (`1.72–1.85 us/tick`)
  - Empirical speedup: **3.57x–3.86x** (`> 1.2x` target)
- `scanCairnVisibleBatch` (512 cairns x 100 calls, fresh TypedArray copy per call):
  - WASM: **0.185–0.402 ms** (`1.85–4.02 us/batch`)
  - Pure-TS fallback: **1.440–1.581 ms** (`14.40–15.81 us/batch`)
  - Empirical speedup: **3.94x–7.77x** (`> 1.2x` target)
- Existing `cairns.test.ts` budget check: `idle=0.130–0.144 us/tick`, `active(80)=0.41–0.43 us/tick` (budget `50 us/tick`).

## Verification

- `node packages/sim/src/cairns/wasm/build.ts --check`: passed (`1,307 B <= 4,096 B`)
- `pnpm exec biome check` (6 TS files): `Checked 6 files in 7ms. No fixes applied.`
- `pnpm --filter @arcward/sim exec tsc --noEmit`: 0 errors
- `pnpm --filter @arcward/sim exec vitest run --project node`: 63/63 passed, 507/507 passed (1 skipped)
- `pnpm --filter @arcward/web build`: `✓ built in 1.03s`
- `node tools/check/src/cli.ts`: 0 errors in touched files (18 pre-existing failures on base `7e30ef12` in unrelated files)
- IP scan on diff & new files: `IP_CLEAN`.
