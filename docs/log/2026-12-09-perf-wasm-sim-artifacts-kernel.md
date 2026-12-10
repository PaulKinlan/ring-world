# WebAssembly RK2 Advection, Visibility & Acoustic Kernel for `packages/sim/src/artifacts`

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-flash-next]` (`ui-craft`)
- **Branch:** `antigravity/perf-wasm-sim-artifacts-kernel`
- **Base:** `origin/main` (`0d5dcfc2`)

## Summary

Implemented a zero-import, single-page (`65,536 B`, `0` `memory.grow`) hand-written WebAssembly kernel (`2,899 B <= 4,096 B`) for `packages/sim/src/artifacts`, accelerating batch RK2 river-bottle advection (`advectUniformBottleBatch`), cached visibility/patina queries (`RingArtifactLog.queryVisible`), and stereo wind-chime proximity/gain/pan scans (`RingArtifactLog.queryAudibleChimes`), while removing per-substep `normalisePos` object allocations in `packages/sim/src/artifacts/advect.ts`.

### Files Added / Modified
- `packages/sim/src/artifacts/wasm/artifacts-kernel.wat` — Hand-written float64 WAT kernel (`2,899 B <= 4,096 B`, `0` imports, static 1-page memory):
  - `$fmod_pos` (fast paths + Veltkamp 27-bit split `twoProd`), `$floor_mod`, `$normalise_scalar`, and `$delta_pos_s` matching `@arcward/core` at 0-ULP parity.
  - `$hypot2` / `$hypot3` overflow-safe Euclidean norms.
  - `advect_uniform_batch`: vectorized RK2 drift advection with speed cap, shore/sea beaching, 2-step stagnant stall detection, and seam wrapping (`<= 256` per chunk).
  - `scan_visible`: range check, distance, and `[0, 1]` weathering patina scan (`<= 256` per chunk).
  - `scan_audible_chimes`: audibility radius (`180 m`) filter, quadratic attenuation gain, horizontal distance, and `-0 -> +0` canonicalized stereo pan (`<= 256` per chunk).
- `packages/sim/src/artifacts/wasm/artifacts-kernel.wasm` & `bytes.ts` — Compiled binary (`2,899 B`) and base64 payload.
- `packages/sim/src/artifacts/wasm/build.ts` — `wat2wasm` build + `--check` verifier with fallback binary+TS sync check when `wat2wasm` is absent.
- `packages/sim/src/artifacts/wasm/runtime.ts` — Pure-JS `B64_LUT` decoder (`0` `atob` / `Buffer`), cached `(owner, version)` SoA buffer sync, stateless multi-chunk batch entry points, and transparent pure-TS fallback (`WebAssembly === undefined`, throwing `Module`, or mid-stream toggle).
- `packages/sim/src/artifacts/advect.ts` — In-place zero-alloc coordinate normalization in `writeClampedPos` and `hypot2` alignment with WASM.
- `packages/sim/src/artifacts/log.ts` — Cached SoA visibility and audible-chime buffers invalidated on artifact mutation or state step.
- `packages/sim/src/artifacts/wasm.test.ts` — Binary invariant checks, 384-element multi-chunk 0-ULP `Object.is` parity checks + `stepRiverBottle` uniform parity, fallback tests, and Rule-9 `10x` `measureBudget` benchmarks.

## Measurements (`measureBudget`)

- `artifacts-kernel.wasm`: **2,899 bytes** (`<= 4,096 B`), `0` imports, static 1-page (`65,536 B`, `grow(1)` throws).
- `advectUniformBottleBatch` (256 bottles x 32 substeps x 4 rounds):
  - WASM: **0.350 ms** (TS fallback: **1.328 ms**, **3.80x speedup**, Rule-9 budget cap `20 ms`).
- `scanAudibleChimesBatch` (256 chimes x 100 calls):
  - WASM: **0.233 ms** (TS fallback: **0.598 ms**, **2.57x speedup**, Rule-9 budget cap `20 ms`).
- `artifacts.test.ts`: `idle=0.135 us/tick`, `active(32)=10.67 us/tick` (budget `100 us/tick`).

## Verification

- `node packages/sim/src/artifacts/wasm/build.ts --check`: PASS (`2,899 B <= 4,096 B`)
- `pnpm exec biome check` (6 TS files): PASS (`0` fixes)
- `pnpm --filter @arcward/sim exec tsc --noEmit`: 0 errors
- `pnpm --filter @arcward/sim exec vitest run --project node` (run below)
- `node tools/check/src/cli.ts`: 17/17 PASS
- `pnpm --filter @arcward/web build`: PASS
- Diff IP scan: `IP_CLEAN`
