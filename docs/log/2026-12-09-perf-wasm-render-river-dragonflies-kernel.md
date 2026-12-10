# 2026-12-09: `render/river-dragonflies` Zero-Import WAT/WASM Placement Kernel (`Refs #736, #3111`)

- **Tool / Model:** Antigravity (`render-trees`)
- **Branch:** `antigravity/perf-wasm-render-river-dragonflies-kernel` (off `origin/main`)
- **Scope:** Strictly `packages/render/src/river-dragonflies/{placement.ts,wasm/*}` and this log (`0` edits to `pass.ts`, `*.wgsl`, `packages/render/src/index.ts`, `packages/core`, or `pnpm-lock.yaml`).

## Summary of Changes

1. **Zero-import WAT/WASM Kernel ([river-dragonflies-kernel.wat](file:///packages/render/src/river-dragonflies/wasm/river-dragonflies-kernel.wat), `3,162 B` compiled [river-dragonflies-kernel.wasm](file:///packages/render/src/river-dragonflies/wasm/river-dragonflies-kernel.wasm)):**
   - Strictly `<= 4,096 B` synchronous compilation (`0` WASM imports), declaring static single-page linear memory `(memory (export "mem") 1 1)` (`65,536 B`, no dynamic resizing).
   - Exports `mem`, `prepDragonflyCells() -> i32`, `evalDragonflyCell(candIdx, hC, hSP, hSM, hUP, hUM, recordCount) -> i32`, and `packDragonflyInstances(recordCount, camAbsS, camU, circM, cap, maxR) -> i32`.
   - `prepDragonflyCells` scans concentric shells `0..7` (`<= 225` cells), applies native `i64` SplitMix64 hashing (`0` heap `BigInt` allocations), O'Neill Option B window-strip exclusion (`windowBandPairCount`, even `6` & odd `3` bands, `0.015 / pairs` margin), and spawn filtering before probing heights.
   - `evalDragonflyCell` checks shoreline/wetland bounds (`-2.5 m <= hC <= 3.5 m`, `minH <= 0.35`, `maxH >= 0.0`), computes scaled overflow-safe shoreline gradient tangents, applies degree-10/11 Maclaurin `cosSmall`/`sinSmall` (`<= 1.5e-13` error on `[-0.45, +0.45]` rad) matching TS fallback bit-for-bit, enforces anchor & `±dartSpanM` O'Neill Option B exclusion, and writes exact `f64` dragonfly records directly into linear memory (`recAbsS`, `recU`, `recProps`).
   - `packDragonflyInstances` filters cached dragonflies within `maxRadius = 105 m`, runs `Float32Array`-matched partial selection sort (`cap` = `64` `low` / `144` `high`), and packs camera-relative `48 B` instance structs (`packed[144 * 12]`).
   - All three exported functions clamp/guard invalid indices, counts, `cap <= 0`, `circM <= 0`, `cellM <= 0`, and non-finite inputs cleanly without trapping.

2. **Build, Bytes & Zero-Dependency Runtime ([build.ts](file:///packages/render/src/river-dragonflies/wasm/build.ts), [bytes.ts](file:///packages/render/src/river-dragonflies/wasm/bytes.ts), [runtime.ts](file:///packages/render/src/river-dragonflies/wasm/runtime.ts)):**
   - Pure-JS `B64_LOOKUP` (`Int16Array(128)`) decoder in `runtime.ts` with `0` `atob`/`Buffer` references anywhere in `runtime.ts` or `placement.ts`.
   - Degrades cleanly to an identically laid-out `ArrayBuffer(39_680)` pure-TS backing when `WebAssembly` is undefined or `WebAssembly.Module` throws, and supports runtime TS fallback toggling via `setForceRiverDragonfliesTsFallback`.

3. **Zero-Allocation Placement Hook ([placement.ts](file:///packages/render/src/river-dragonflies/placement.ts)) & Unit/Parity Tests ([wasm.test.ts](file:///packages/render/src/river-dragonflies/wasm/wasm.test.ts)):**
   - `createRiverDragonfliesScratch()` binds `packed`, `sortIdx`, and `sortDistSq` directly onto WASM linear memory (or TS fallback `ArrayBuffer`) and syncs the preallocated `288`-record `records` pool in-place only on cache misses (`0` warm per-frame heap/`BigInt` allocations, exact injectable `RiverDragonfliesHeightSampler` probe order/count preserved).
   - `wasm.test.ts` (`6/6`) verifies `<= 4,096 B` (`3,162 B`), `0` imports, static 1-page memory (`65,536 B`), pure-JS base64 decoding, `resolveWat2Wasm() !== null`-guarded `build.ts --check`, bounds/`NaN` clamping across all 3 WASM entry points, `0`-ULP `Uint32Array` & `Object.is` parity across open wetlands/`low` 64-sort/negative seam/synthetic terrain/non-wetland thresholds/O'Neill Option B `6` & `3` bands/deep ocean skips, interleaved dual scratches + mid-stream TS fallback toggles, `WebAssembly === undefined`/throwing `Module` fallback, and Rule-9 `measureBudget`.

## Verification & Measured Budgets

- `./node_modules/.bin/biome check --vcs-enabled=false packages/render/src/river-dragonflies` (`8` files): PASS (`0` errors, `0` warnings, `0` fixes)
- `node packages/render/src/river-dragonflies/wasm/build.ts --check`: PASS (`3,162 B <= 4,096 B`, exact match with committed `.wasm` & `bytes.ts`)
- `pnpm --filter @arcward/render run typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/river-dragonflies/`: **`2/2` files, `12/12` tests PASS**:
  - `wasm.test.ts`: `[river-dragonflies-wasm] warmPack: WASM=21.20 us (norm=21.20 us) vs TS=124.45 us (5.87x), coldRebuild: WASM=55.31 us (norm=55.31 us) vs TS=418.27 us (7.56x)` (full-suite run: `warmPack: WASM=20.46 us vs TS=135.95 us (6.64x), coldRebuild: WASM=55.17 us vs TS=422.86 us (7.66x)`). Well inside `0.05 ms` (`0.50 ms` CI) warm and `0.30 ms` (`3.0 ms` CI) cold budgets.
  - `pass.test.ts`: `cpu.river-dragonflies warm pack: 0.0229 ms raw (0.0229 ms norm, factor=1.00)` (full-suite run: `0.0242 ms norm`, budget `0.15 ms`, 10x guard `1.5 ms`).
- `pnpm --filter @arcward/render exec vitest run --project node`: **`259/259` files, `1,601/1,601` tests PASS**
- `node tools/check/src/cli.ts`: **17/17 repo checks PASS**
- `pnpm --filter @arcward/web run build`: PASS (`built in 1.03s`)
