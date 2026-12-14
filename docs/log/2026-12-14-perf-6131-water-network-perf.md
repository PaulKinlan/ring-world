# Session Log — 2026-12-14: Accelerate `waterNetwork` Generation (`#6131`)

- **Issue:** `#6131` (`perf(worldgen): accelerate waterNetwork generation with Fixed-Width v128 SIMD / zero-alloc fast path (2.79 ms hotspot)`)
- **Branch:** `antigravity/perf-6131-water-network-perf`
- **Owned scope:** `packages/worldgen/src/water/**` + `docs/log/2026-12-14-perf-6131-water-network-perf.md`

## Baseline (`origin/main@6e8beab7c`)

`pnpm --filter @arcward/worldgen exec vitest bench --run --project "node (bench)" src/water/water.bench.ts`:
- `waterNetwork(small)` WASM: mean `2.7770 ms` (`min 2.5505 ms`, `p75 2.8820 ms`, `p99 3.3225 ms`)
- `waterNetwork(small)` Pure TS: mean `11.6979 ms` (`min 10.8711 ms`, `p75 11.6273 ms`, `p99 16.1522 ms`)

Baseline sub-phase profile (`small`, `nx=173, ny=173, n=29929, cellM=1024`):
- `fillWaterBaseGridWasm`: `986.9 us`
- `solvePriorityFloodWasm`: `712.8 us`
- `finishLakes`: `458.7 us`
- `fillProvinceMaskWasm`: `410.8 us`
- `saturateDischarge` (JS loop): `369.0 us`
- `applyRouteNoiseWasm`: `126.4 us`
- `accumulateDischargeWasm`: `107.6 us`
- Array allocation & `terminalLakes`: `~38.9 us`

## Changes Implemented (Zero-ULP Parity, `0` Relaxed SIMD)

1. **`packages/worldgen/src/water/network/wasm/flood-kernel.wat` & `flood.ts` (`3984 B <= 4096 B`):**
   - Vectorized `fillProvinceMask` with row-hoisted `ddy^2[0..24]` scratch and Fixed-Width `f64x2` (`v128`) 2-column SIMD evaluation preserving strict `<` tie-breaking.
   - Added Fixed-Width `i32x4` `$hash2_x4`, refactored `solvePriorityFlood` via `$floodFromHeap` + `memory.fill`, and gated tie hashing to active `i32` blocks (`flags4 !== 0`) plus `outCell` (skipping ~81% unused unmasked hashes).
   - Fused Fixed-Width `f64x2` SIMD `saturateDischarge` (`maxQ > 0`) directly into `accumulateDischarge`, eliminating the separate JS saturation pass over `n` cells when WASM succeeds.
2. **`packages/worldgen/src/water/wasm/water-ground-kernel.wat` & `runtime.ts` (`3807 B <= 4096 B`):**
   - Vectorized `$accumOctavesBand` 2D gradient dot products and horizontal/vertical bilinear blends (`d00/d01`, `d10/d11`, `a/b`) using Fixed-Width `f64x2` (`v128`) + `v128.load64_zero`/`v128.load64_lane`.
   - Replaced byte-by-byte JS band mask copy in `runtime.ts` with `bufMask.set(mask.subarray(...))` and an early-break non-zero scan.
3. **`packages/worldgen/src/water/network/lakes.ts`:**
   - Replaced per-depression `groups: number[][]` and puddle `wet: number[]` heap allocations in `finishLakesImpl` with pooled typed-array singly-linked lists (`LAKE_SCRATCH.head`, `next`, `wetCount`, `maxDepth`) filled in reverse order (preserving ascending cell order) and cleared deterministically in `try/finally`.
   - Added lossless pre-pruning of tiny/shallow open puddles (`!closed && (count < LAKE_MIN_CELLS || preMaxDepth < LAKE_MIN_DEPTH_M)`) before `keepFourConnected`, replaced Pure-TS `Set`/array allocations in `keepFourConnected` with an epoch-tagged typed-array BFS, and hoisted cross-module constants/array views out of the inner loops.
4. **`packages/worldgen/src/water/network/scratch.ts`, `tree.ts`, `network.ts`, `features.ts`:**
   - Added `scratch.ts` typed-array pools for non-escaping `Build` arrays (`buildTreePooled` used only by `generateWaterNetwork` and `generateWaterNetworkForCarve`), tree column/site temporaries, and `finishTree` channel scratch. Exported `buildTree`/`buildTreeTs` continue returning fresh unaliased arrays.
   - Eliminated per-channel `{ widthM, depthM, speedMps }` object allocations in `finishTree` by batching active channels (`q > 0`) through `@arcward/detmath`'s `dpowBatch` (`0-ULP` identical to `dpow`).
   - Hoisted `ddy^2` per row in Pure-TS `fillProvinceMask` fallback and pooled `kindOf`/`mainUp` in `findFeatures`.
5. **`packages/worldgen/src/water/network/wasm/flood.test.ts`:**
   - Added bit-for-bit (`Buffer.compare === 0`) WASM vs Pure-TS parity & reverse-order cross-ring pool isolation tests across all ring presets (`orbital`, `small`, `tuned`, `bishop`, `great`) for `generateWaterNetwork` and `generateWaterNetworkForCarve`.

## After Measurements & WASM Budgets

`pnpm --filter @arcward/worldgen exec vitest bench --run --project "node (bench)" src/water/water.bench.ts`:
- `waterNetwork(small)` WASM: mean **`1.8099 ms`** (`min 1.6953 ms`, `p75 1.9113 ms`, `p99 2.1558 ms`) — **`1.53x` faster (`-34.8%` vs `2.7770 ms` baseline)**
- `waterNetwork(small)` Pure TS: mean **`11.5988 ms`** (`min 11.2570 ms`, `p75 11.5772 ms`, `p99 14.0967 ms`)
- `provinceCarve(cold)` WASM (downstream caller): mean **`2.3269 ms`** (`great` cold `4.64 ms`)

WASM binary sizes (`build.ts --check` verified, `0` Relaxed SIMD opcodes):
- `packages/worldgen/src/water/wasm/water-ground-kernel.wasm`: `3807 B` (`<= 4096 B`)
- `packages/worldgen/src/water/network/wasm/flood-kernel.wasm`: `3984 B` (`<= 4096 B`)
- `packages/worldgen/src/water/network/wasm/network-kernel.wasm`: `2855 B` (`<= 4096 B`)

## Verification

- `node packages/worldgen/src/water/wasm/build.ts --check`: passed (`3807 bytes <= 4096`)
- `node packages/worldgen/src/water/network/wasm/build.ts --check`: passed (`network-kernel.wasm=2855B, flood-kernel.wasm=3984B`)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/water/network/wasm/flood.test.ts`: passed (`6/6`)
- Stage 1 off-GPU check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`): verified on branch commit (`0` Chromium launched).
