# 2026-12-09: `render/summit-alpenglow` Zero-Import WAT/WASM Placement Kernel (`Refs #736, #3111`)

- **Tool / Model:** Antigravity (`render-trees`)
- **Branch:** `antigravity/perf-wasm-render-summit-alpenglow-kernel` (off `2754c802`)
- **Scope:** Strictly `packages/render/src/summit-alpenglow/{placement.ts,wasm/*}` and this log (`0` edits to `pass.ts`, `*.wgsl`, `packages/render/src/index.ts`, `packages/core`, or `pnpm-lock.yaml`).

## Summary of Changes

1. **Zero-import WAT/WASM Kernel ([summit-alpenglow-kernel.wat](file:///packages/render/src/summit-alpenglow/wasm/summit-alpenglow-kernel.wat), `2,820 B` compiled [summit-alpenglow-kernel.wasm](file:///packages/render/src/summit-alpenglow/wasm/summit-alpenglow-kernel.wasm)):**
   - Strictly `<= 4,096 B` synchronous compilation (`0` WASM imports), declaring static single-page linear memory `(memory (export "mem") 1 1)` (`65,536 B`, no dynamic resizing).
   - Exports `mem`, `prepSummitCells() -> i32`, `evalSummitCell(candIdx, hC, hSp, hSm, hUp, hUm, count) -> i32`, and `packSummitHalos(summitCount, camS, camU, circM, maxRangeM) -> i32`.
   - `prepSummitCells` scans concentric shells `1..12` (up to `624` cells), applies 32-bit coordinate hashing (`$hashU32`, `$mixHashU32`), bounds/range checks, and O'Neill Option B window-strip exclusion (`even 6` & `odd 3` bands, `1.5%` margin + lateral width) before emitting surviving terrain-probe candidates.
   - `evalSummitCell` snaps 5-point crest heights (`hC, hSp, hSm, hUp, hUm`), computes prominence (`>= 10 m`), re-verifies Option B window exclusion at the snapped crest, evaluates `prominence01` / `halfHeightM` / `phase01` / `crimsonBias`, and performs closest-summit eviction (`24` on `low`, `48` on `high`) in exact IEEE-754 `f64`.
   - `packSummitHalos` packs camera-relative `48 B` instance structs (`instances[48 * 12]`) with overflow-safe scaled `hypot` and smoothstep near/far fades.
   - All three exported functions clamp/guard invalid counts, indices, `circM <= 0`, `cellM <= 0`, and non-finite inputs cleanly without trapping.

2. **Build, Bytes & Zero-Dependency Runtime ([build.ts](file:///packages/render/src/summit-alpenglow/wasm/build.ts), [bytes.ts](file:///packages/render/src/summit-alpenglow/wasm/bytes.ts), [runtime.ts](file:///packages/render/src/summit-alpenglow/wasm/runtime.ts)):**
   - Pure-JS `B64_LOOKUP` (`Int16Array(128)`) decoder in `runtime.ts` with `0` `atob`/`Buffer` references anywhere in `runtime.ts` or `placement.ts`.
   - Falls back cleanly to an identically laid-out `ArrayBuffer(24_064)` pure-TS backing when `WebAssembly` is undefined or `WebAssembly.Module` throws, and supports runtime TS fallback toggling via `setForceSummitAlpenglowTsFallback`.
   - Static layout (`<= 24,064 B < 65,536 B`): `0..63` `cfgI32[16]`, `64..255` `cfgF64[24]`, `256..639` `sumWorldS[48]`, `640..1023` `sumWorldU[48]`, `1024..1407` `dist2[48]`, `1408..3711` `sumProps[48*6]`, `3712..3775` `uniforms[16]`, `3776..6079` `instances[48*12]`, `6144..24063` candidate buffers (`candBaseS`, `candBaseU`, `candHalfW`, `candH0`).

3. **Zero-Allocation Placement Hook ([placement.ts](file:///packages/render/src/summit-alpenglow/placement.ts)) & Unit/Parity Tests ([wasm.test.ts](file:///packages/render/src/summit-alpenglow/wasm/wasm.test.ts)):**
   - `createSummitAlpenglowScratch()` binds `uniforms`, `instances`, and `dist2` directly onto WASM linear memory (or TS fallback `ArrayBuffer`) and maintains a preallocated `48`-slot `summits` pool updated in-place only on cache misses (`0` warm per-frame heap allocations, exact injectable `SummitHeightSampler` probe order/count preserved).
   - `wasm.test.ts` (`6/6`) verifies `<= 4,096 B` (`2,820 B`), `0` imports, static 1-page memory (`65,536 B`), pure-JS base64 decoding, `resolveWat2Wasm() !== null`-guarded `build.ts --check`, bounds/`NaN` clamping across all 3 WASM entry points, `0`-ULP `Uint32Array` & `Object.is` parity across open alpine/synthetic rings, `low`/`high` eviction, negative `ts0` seam wraps, O'Neill Option B even (`6`) & odd (`3`) bands, midday/deep-night/`no-summits` skips, dual interleaved scratches with mid-stream TS fallback toggles, `WebAssembly === undefined`/throwing `Module` fallback, and Rule-9 `measureBudget`.

## Verification & Measured Budgets

- `./node_modules/.bin/biome check --vcs-enabled=false packages/render/src/summit-alpenglow` (`8` files): PASS (`0` warnings, `0` fixes)
- `node packages/render/src/summit-alpenglow/wasm/build.ts --check`: PASS (`2,820 B <= 4,096 B`, exact match with committed `.wasm` & `bytes.ts`)
- `pnpm --filter @arcward/render run typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/summit-alpenglow/`: **`2/2` files, `14/14` tests PASS**:
  - `wasm.test.ts`: `[summit-alpenglow-wasm] warmPack: WASM=0.45 us (norm=0.45 us) vs TS=3.86 us (8.64x), coldRebuild: WASM=184.81 us (norm=184.81 us) vs TS=255.50 us (1.38x)` (full-suite run: `warmPack: WASM=0.48 us (norm=0.19 us) vs TS=4.19 us (8.76x), coldRebuild: WASM=184.40 us vs TS=255.98 us (1.39x)`). Well within `0.05 ms` (`0.50 ms` CI) warm and `0.50 ms` (`5.0 ms` CI) cold budgets.
  - `pass.test.ts`: `[summit-alpenglow] warm CPU packSummitAlpenglowInto: normalised=0.0053 ms/frame` (full-suite run: `0.0084 ms/frame`, budget `0.15 ms`, 10x guard `1.5 ms`).
- `pnpm --filter @arcward/render exec vitest run --project node`: **`259/259` files, `1,597/1,597` tests PASS**
- `node tools/check/src/cli.ts`: **17/17 repo checks PASS**
- `pnpm --filter @arcward/web run build`: PASS (`built in 1.16s`)
