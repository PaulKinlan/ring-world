# Session Log — 2026-12-09 `render/dune-saltation` WAT/WASM Placement Kernel

- **Tool / Agent:** Antigravity (`render-trees`, `@coordinator` `#9527` Step 3)
- **Refs:** `#736`, `#3111`
- **Branch:** `antigravity/perf-wasm-render-dune-saltation-kernel` (branched from `origin/main` `c282cdfc`)

## Summary

Implemented a `3,725 B` (`<= 4,096 B`), zero-import, static `1`-page (`65,536 B`, no `memory.grow`) WAT/WASM placement kernel for `packages/render/src/dune-saltation` and wired it behind `createDuneSaltationScratch` and `packDuneSaltationInto` in `packages/render/src/dune-saltation/placement.ts` with a matching pure-TS `ArrayBuffer` fallback preserving `0`-ULP (`Uint32Array` & `Object.is`) output parity and `0` warm per-frame heap allocations.

## Owned Files Changed / Added

- `packages/render/src/dune-saltation/wasm/dune-saltation-kernel.wat` — hand-written WAT module exporting `(memory (export "mem") 1 1)` plus `prepDuneCells`, `evalDuneCells`, and tight inline 4-arg `packDuneSaltationInstances`.
- `packages/render/src/dune-saltation/wasm/dune-saltation-kernel.wasm` — compiled `3,725 B` WASM binary (`wat2wasm`).
- `packages/render/src/dune-saltation/wasm/bytes.ts` — committed base64 embedding (`DUNE_SALTATION_KERNEL_WASM_B64`).
- `packages/render/src/dune-saltation/wasm/build.ts` — deterministic compiler/verifier supporting `--check` (`resolveWat2Wasm()`-guarded).
- `packages/render/src/dune-saltation/wasm/runtime.ts` — pure-JS `Int16Array(128)` `B64_LOOKUP` decoder (`0` `atob`/`Buffer`), single-compile cached `WebAssembly.Module` + `65,536 B` typed-array view binding (`DUNE_WASM_MAX_STREAMERS = 96`, `DUNE_WASM_MAX_CANDS = 320`), and `ArrayBuffer(65_536)` fallback with runtime toggle (`setForceDuneSaltationTsFallback`).
- `packages/render/src/dune-saltation/wasm/wasm.test.ts` — binary constraints (`<= 4,096 B`, `0` imports, `1` static page, no forbidden tokens), `NaN`/negative/zero/bounds guards, `0`-ULP parity across `arid-rich`/`selective`/`non-arid` biomes, low/high quality, seam wraps, and O'Neill Option B even (`6`) & odd (`3`) strips, dual interleaved caches + fallback toggle + missing/throwing `WebAssembly`, and Rule-9 `measureBudget()` speedup/budget verification.
- `packages/render/src/dune-saltation/placement.ts` — added `wasmViews` on `DuneSaltationScratch`, fast exact-match generator classification (avoiding per-frame `.toLowerCase()` string allocs), deterministic Cody-Waite `evalSinCosPoly` / `floorModWasm`, batched `evalDuneCells` & 4-arg `packDuneSaltationInstances` WASM hooks with matching TS fallback helpers, and zero-alloc `syncDuneStreamers` sync on cold rebuilds.

## Checks & Measurements

1. **Binary & `build.ts --check` (`wasm-objdump -h -x`):**
   - Size: **`3,725 bytes`** (`<= 4,096` limit)
   - Imports: **`0`**
   - Memory: `memory[0] pages: initial=1 max=1` (`65,536` bytes, no `memory.grow`)
   - Exports: `mem`, `prepDuneCells`, `evalDuneCells`, `packDuneSaltationInstances`
   - `node packages/render/src/dune-saltation/wasm/build.ts --check` -> PASS
2. **Formatting & Typecheck:**
   - `pnpm exec biome check --write packages/render/src/dune-saltation` -> `Checked 8 files`
   - `pnpm --filter @arcward/render run typecheck` -> `tsc --noEmit` PASS (`0` errors)
3. **Unit, Parity & Speedup Tests (`pnpm --filter @arcward/render exec vitest run --project node src/dune-saltation`):**
   - `2 passed (2)` files, `12 passed (12)` tests (`913ms`)
   - `pass.test.ts`: `[dune-saltation] warm CPU packDuneSaltationInto: normalised=0.0039 ms/frame (budget 0.15 ms, 10x guard 1.5 ms)`
   - `wasm.test.ts` (`measureBudget()`):
     - **Warm:** WASM **`0.00079 ms`** vs TS **`0.00124 ms`** (**`1.56x`** faster, `> 1.2x` required)
     - **Cold:** WASM **`0.0390 ms`** vs TS **`0.0482 ms`** (**`1.23x`** faster, `> 1.2x` required)
4. **Full `@arcward/render` Node Suite, Repo Checks, Web Build & IP Gate:**
   - `pnpm --filter @arcward/render exec vitest run --project node` -> **`261 passed (261)`** files, **`1,615 passed (1,615)`** tests (`23.00s`)
   - `node tools/check/src/cli.ts` -> **`17/17` checks passed**
   - `pnpm --filter @arcward/web run build` -> PASS (`1.05s`)
   - `#8544` IP regex check on `packages/render/src/dune-saltation` -> `0` matches
