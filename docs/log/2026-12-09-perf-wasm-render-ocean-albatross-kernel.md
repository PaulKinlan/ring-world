# 2026-12-09: `render/ocean-albatross` Zero-Import WAT/WASM Placement Kernel (`Refs #736, #3111`)

- **Tool / Model:** Antigravity (`render-trees`)
- **Branch:** `antigravity/perf-wasm-render-ocean-albatross-kernel` (off `0d1f67b0`)
- **Scope:** Strictly `packages/render/src/ocean-albatross/{placement.ts,wasm/*}` and this log (`0` edits to `pass.ts`, `*.wgsl`, `packages/render/src/index.ts`, `packages/core`, or `pnpm-lock.yaml`).

## Summary of Changes

1. **Zero-import WAT/WASM Kernel ([ocean-albatross-kernel.wat](file:///packages/render/src/ocean-albatross/wasm/ocean-albatross-kernel.wat), `3,027 B` compiled [ocean-albatross-kernel.wasm](file:///packages/render/src/ocean-albatross/wasm/ocean-albatross-kernel.wasm)):**
   - Strictly `<= 4,096 B` synchronous compilation (`0` WASM imports), declaring static single-page linear memory `(memory (export "mem") 1 1)` (`65,536 B`, no dynamic resizing).
   - Exports `mem`, `prepAlbatrossCells() -> i32`, `evalAlbatrossCell(candIdx, axisS, axisU, recordCount) -> i32`, and `packAlbatrossInstances(recordCount, camAbsS, camU, circM, cap, maxR) -> i32`.
   - `prepAlbatrossCells` replaces JS heap `BigInt` SplitMix64 operations with native 64-bit `i64` arithmetic across concentric shells `0..7` (up to `225` cells), performing bounds/radius filtering, O'Neill Option B glass window exclusion (`windowBandPairCount`, even `6` & odd `3` bands, `0.015 / pairs` margin), spawn-threshold checks, and orbit jitter.
   - `evalAlbatrossCell` evaluates surviving ocean cells (`1..3` seabirds per cell) with native `i64` SplitMix64, enforces bird anchor & `±glideSpanM` O'Neill Option B exclusion, and writes exact IEEE-754 `f64` seabird records directly into linear memory (`recAbsS`, `recU`, `recProps`).
   - `packAlbatrossInstances` filters records by `maxRadius = 660 m`, runs `Float32Array`-matched partial selection sort (`cap` = `36` `low` / `80` `high`), and packs camera-relative `48 B` instance structs (`packed[80 * 12]`).
   - All three exported functions clamp/guard invalid indices, counts, `cap <= 0`, `circM <= 0`, `cellM <= 0`, and non-finite coordinates cleanly without trapping.

2. **Build, Bytes & Zero-Dependency Runtime ([build.ts](file:///packages/render/src/ocean-albatross/wasm/build.ts), [bytes.ts](file:///packages/render/src/ocean-albatross/wasm/bytes.ts), [runtime.ts](file:///packages/render/src/ocean-albatross/wasm/runtime.ts)):**
   - Pure-JS `B64_LOOKUP` (`Int16Array(128)`) decoder in `runtime.ts` with `0` `atob`/`Buffer` references anywhere in `runtime.ts` or `placement.ts`.
   - Falls back cleanly to an identically laid-out `ArrayBuffer(33_792)` pure-TS backing when `WebAssembly` is undefined or `WebAssembly.Module` throws, and supports runtime TS fallback toggling via `setForceOceanAlbatrossTsFallback`.

3. **Zero-Allocation Placement Hook ([placement.ts](file:///packages/render/src/ocean-albatross/placement.ts)) & Unit/Parity Tests ([wasm.test.ts](file:///packages/render/src/ocean-albatross/wasm/wasm.test.ts)):**
   - `createOceanAlbatrossScratch()` binds `packed`, `sortIdx`, and `sortDistSq` directly onto WASM linear memory (or TS fallback `ArrayBuffer`) and syncs the preallocated `160`-record `records` pool in-place only on cache misses (`0` warm per-frame heap/`BigInt` allocations, exact injectable `OceanAlbatrossHeightSampler` probe order/count preserved).
   - `wasm.test.ts` (`6/6`) verifies `<= 4,096 B` (`3,027 B`), `0` imports, static 1-page memory (`65,536 B`), pure-JS base64 decoding, `resolveWat2Wasm() !== null`-guarded `build.ts --check`, bounds/`NaN` clamping across all 3 WASM entry points, `0`-ULP `Uint32Array` & `Object.is` parity across open pelagic/`low` 36-sort/negative seam/synthetic terrain/non-pelagic/O'Neill Option B `6` & `3` bands/dry-land skips, interleaved dual scratches + mid-stream TS fallback toggles, `WebAssembly === undefined`/throwing `Module` fallback, and Rule-9 `measureBudget`.

## Verification & Measured Budgets

- `./node_modules/.bin/biome check --vcs-enabled=false packages/render/src/ocean-albatross` (`8` files): PASS (`0` warnings, `0` fixes)
- `node packages/render/src/ocean-albatross/wasm/build.ts --check`: PASS (`3,027 B <= 4,096 B`, exact match with committed `.wasm` & `bytes.ts`)
- `pnpm --filter @arcward/render run typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/ocean-albatross/`: **`2/2` files, `12/12` tests PASS**:
  - `wasm.test.ts`: `[ocean-albatross-wasm] warmPack: WASM=3.65 us (norm=3.65 us) vs TS=15.28 us (4.19x), coldRebuild: WASM=31.64 us (norm=31.64 us) vs TS=327.80 us (10.36x)` (full-suite run: `warmPack: WASM=3.59 us vs TS=14.77 us (4.11x), coldRebuild: WASM=31.18 us (norm=23.20 us) vs TS=321.75 us (10.32x)`). Well inside `0.05 ms` (`0.50 ms` CI) warm and `0.30 ms` (`3.0 ms` CI) cold budgets.
  - `pass.test.ts`: `cpu.ocean-albatross warm pack: 0.0203 ms raw (0.0203 ms norm, factor=1.00)` (full-suite run: `0.0193 ms norm`, budget `0.15 ms`, 10x guard `1.5 ms`).
- `pnpm --filter @arcward/render exec vitest run --project node`: **`259/259` files, `1,601/1,601` tests PASS**
- `node tools/check/src/cli.ts`: **17/17 repo checks PASS**
- `pnpm --filter @arcward/web run build`: PASS (`built in 995ms`)
