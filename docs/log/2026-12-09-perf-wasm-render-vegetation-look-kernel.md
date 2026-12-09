# 2026-12-09 — `render/vegetation-look` WAT/WASM Kernel (`Refs #736`, `#162`)

- **Tool / Model:** Antigravity (`@render-trees`, `auto`)
- **Branch:** `antigravity/perf-wasm-render-vegetation-look-kernel`
- **Refs:** `#736`, `#162`

## What I Did

1. **Hand-wrote `packages/render/src/vegetation-look/wasm/veg-kernel.wat`** and compiled it via `packages/render/src/vegetation-look/wasm/build.ts` (`wat2wasm` + `WebAssembly.validate` + `--check` reproducibility verification) into `veg-kernel.wasm` and `bytes.ts`:
   - **Size:** `4,081 bytes` (strictly `<= 4,096 B` synchronous `new WebAssembly.Module` cap; `15 B` headroom).
   - **Imports:** `0` (`WebAssembly.Module.imports(mod)` is `[]`).
   - **Memory:** Fixed 2-page static linear memory (`(memory (export "mem") 2 2)`, `131,072 B`, `0` `memory.grow`).
   - **Exports:**
     - `clumpBatch(count)` — 72-hash 3D periodic foliage clump field + finite-difference normal perturbation + seasonal tinting + micro-detail & distance fade (`1..512` items/call).
     - `windBatch(count, w0, w1, w2, w3)` — hoisted `$windPrep` wind-uniform advection/sway precomputation + 3-layer periodic gust/surge wind sampling (`1..512` items/call).
     - `windTreeBatch(count, mode, w0, w1, w2, w3)` — unified batch kernel handling both `windTreeDisplacement` (`mode=0`, `bend = sway * sqrt(sway)` + leaf flutter) and `windOffset` (`mode=1`, `bend = flex`, no flutter) without sentinel collisions on `isLeaf`, with hoisted `$windPrep` and guarded `$safeSin` (`|angle| >= 1e9` returns status `0` to trigger exact JS `Math.sin`/`Math.cos` fallback).
2. **Implemented `packages/render/src/vegetation-look/wasm/runtime.ts`:**
   - Pure-JS `B64_LUT` (`atob`-free) base64 decoder (`getVegKernelWasmBytes`).
   - Lazy synchronous compilation (`getVegKernelWasmModule`, `seedVegKernelWasmModule`) with automatic pure-TS fallback when `WebAssembly === undefined` or compilation/instantiation fails.
   - Scalar & chunked (`<= 512` items/chunk) batch APIs: `foliageClumpDetailWasm`, `foliageClumpDetailBatchWasm`, `windAtWasm`, `windAtBatchWasm`, `windOffsetWasm`, `windTreeDisplacementWasm`, `windTreeDisplacementBatchWasm`, with input/output buffer-length and per-item fallback status guards.
3. **Minimal wiring in `packages/render/src/vegetation-look/{foliage.ts,wind.ts}`:**
   - Retained exact pure-TS reference implementations (`foliageClumpDetailTs`, `windAtTs`, `windOffsetTs`, `windTreeDisplacementTs`).
   - Wired `foliageClumpDetail`, `windAt`, `windOffset`, and `windTreeDisplacement` (and `windBladeDisplacement` transitively via `windOffset`) to try the WASM kernel first and automatically fall back to pure TS.
4. **Added `packages/render/src/vegetation-look/wasm/wasm.test.ts`:**
   - Verifies `<= 4,096 B`, `0` imports, `atob === undefined` pure-JS `B64_LUT` decode, and `WebAssembly === undefined` cold-boot pure-TS fallback.
   - Differential parity across normal, seasonal tint, far fade, periodic wrap seams, `-0`, `NaN`, `±Infinity`, `1e200`/`1e308` overflow-safe `hypot`, negative/non-finite `isLeaf` & `stiffness`, `|phase| >= 1e9` large-angle fallback, and `1,037`-item chunked batches crossing the `512` static arena boundary (`<= 1e-14` clump, `<= 1e-13` wind/tree/blade).
   - `@arcward/perfkit` `measureBudget` benchmarks (`0` raw `performance.now()`) enforcing Rule-9 `10x` `normalisedMs` caps and printing measured WASM vs pure-TS speedups.

## Measurements (`@arcward/perfkit` `measureBudget`, `N = 512`, `rounds: 6, warmups: 2, pauseMs: 10`)

- **Binary size:** `veg-kernel.wasm` = `4,081 bytes` (`<= 4,096 B`), `0` imports, `131,072 B` fixed static memory.
- **`foliageClumpDetailBatchWasm` (`clumpBatch(512)`):**
  - WASM: `0.1782 ms` normalised (`factor=1.00`) vs Pure-TS: `0.3650 ms` (**`2.05x`** speedup; real budget `<= 0.35 ms`, CI 10x cap `3.5 ms`).
- **`windAtBatchWasm` (`windBatch(512)`):**
  - WASM: `0.0458 ms` normalised (`factor=1.00`) vs Pure-TS: `0.1313 ms` (**`2.86x`** speedup; real budget `<= 0.15 ms`, CI 10x cap `1.5 ms`).
- **`windTreeDisplacementBatchWasm` (`windTreeBatch(512)`):**
  - WASM: `0.1445 ms` normalised (`factor=1.00`) vs Pure-TS: `0.2561 ms` (**`1.77x`** speedup; real budget `<= 0.25 ms`, CI 10x cap `2.5 ms`).

## Verification

- `node packages/render/src/vegetation-look/wasm/build.ts --check` — passed (`4081 bytes <= 4096`).
- `pnpm exec biome check packages/render/src/vegetation-look/wasm/ packages/render/src/vegetation-look/foliage.ts packages/render/src/vegetation-look/wind.ts` — passed (`0` issues).
- `pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json` — passed.
- `CI=1 pnpm --filter @arcward/render exec vitest run --project node src/vegetation-look/` — passed (`2/2` files, `18/18` tests).
- `node tools/check/src/cli.ts` — passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest`).
- `pnpm --filter @arcward/web build` — passed.

## What I Learned

- Factoring `advT = advSpeed * t` instead of `(dx * advSpeed) * t` caused `1.39e-11` floating-point drift at large times (`t = 43_200.5`); preserving JS multiplication associativity inside hoisted `$windPrep` achieved bit-exact `windAt` parity while cutting `windAtBatch(512)` latency by >2x (`0.101 ms -> 0.046 ms`).
- Computing `cos(x)` via `sin(x + pi/2)` lost precision at large angles before mod-`pi` reduction (`4.8e-13`); reducing `x` mod `pi` first to `|y| <= pi/2` and mapping `y -> pi/2 - |y|` kept error `<= 2e-15`.
- Folding `windOffset` into `windTreeBatch` via an explicit `mode` flag (`0` tree, `1` offset) avoided sentinel collisions on negative `isLeaf` inputs while keeping the entire multi-kernel module under `4,096 B`.

## Left Unfinished

- None (ready for coordinator audit and PR landing).
