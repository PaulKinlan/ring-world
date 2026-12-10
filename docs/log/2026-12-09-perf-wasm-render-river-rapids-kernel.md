# Session Log — 2026-12-09 `render/river-rapids` WAT/WASM Placement Kernel

- **Tool / Agent:** Antigravity (`render-trees`, `@coordinator` `#9616` Step 1)
- **Refs:** `#736`, `#3111`
- **Branch:** `antigravity/perf-wasm-render-river-rapids-kernel` (branched from `origin/main` `de69599c`)

## Summary

Implemented a `2,541 B` (`<= 4,096 B`), zero-import, static `2`-page (`131,072 B`, no `memory.grow`) WAT/WASM placement kernel for `packages/render/src/river-rapids` and wired it behind `RiverRapidsCellCache` and `packRiverRapidsInto` in `packages/render/src/river-rapids/placement.ts` with a pure-TS `ArrayBuffer` fallback preserving `0`-ULP (`Uint32Array` & `Object.is`) output parity and `0` warm per-frame heap allocations.

## Owned Files Changed / Added

- `packages/render/src/river-rapids/wasm/river-rapids-kernel.wat` — hand-written WAT module exporting `(memory (export "mem") 2 2)` plus `prepRiverRapidsCells`, `evalRiverRapidsCells`, and `packRiverRapidsInstances`.
- `packages/render/src/river-rapids/wasm/river-rapids-kernel.wasm` — compiled `2,541 B` WASM binary (`wat2wasm`).
- `packages/render/src/river-rapids/wasm/bytes.ts` — committed base64 embedding (`RIVER_RAPIDS_KERNEL_WASM_B64`).
- `packages/render/src/river-rapids/wasm/build.ts` — deterministic compiler/verifier supporting `--check` (`resolveWat2Wasm()`-guarded).
- `packages/render/src/river-rapids/wasm/runtime.ts` — pure-JS `Int16Array(128)` `B64_LOOKUP` decoder (`0` `atob`/`Buffer`), single-compile cached `WebAssembly.Module` + `131,072 B` typed-array view binding (`RIVER_RAPIDS_WASM_MAX_CELLS = 1104`, `RIVER_RAPIDS_WASM_MAX_INSTANCES = 128`, `RIVER_RAPIDS_WASM_STATIC_F32S = 8`), and `ArrayBuffer(131_072)` fallback with runtime toggle (`setForceRiverRapidsTsFallback`).
- `packages/render/src/river-rapids/wasm/wasm.test.ts` — binary constraints (`<= 4,096 B`, `0` imports, `2` static pages, no forbidden tokens), `NaN`/negative/zero/bounds guards, `0`-ULP parity across braided & straight channels, low/high caps, `gridRadius=16`, seam wraps, and O'Neill Option B even (`6`) & odd (`3`) strips, dual interleaved caches + fallback toggle + missing/throwing `WebAssembly`, and Rule-9 `measureBudget()` speedup/budget verification.
- `packages/render/src/river-rapids/placement.ts` — wired `RiverRapidsCellCache` (lazy `anchors` sync getter avoiding unnecessary object materialization on cold rebuilds) and `packRiverRapidsInto` onto `RiverRapidsWasmViews` with exact pure-TS fallback helpers and unbounded `gridRadius > 16` fallback.

## Checks & Measurements

1. **Binary & `build.ts --check` (`wasm-objdump -h -x`):**
   - Size: **`2,541 bytes`** (`<= 4,096` limit)
   - Imports: **`0`**
   - Memory: `memory[0] pages: initial=2 max=2` (`131,072` bytes, no `memory.grow`)
   - Exports: `mem`, `prepRiverRapidsCells`, `evalRiverRapidsCells`, `packRiverRapidsInstances`
   - `node packages/render/src/river-rapids/wasm/build.ts --check` -> PASS
2. **Formatting & Typecheck:**
   - `pnpm exec biome check --write packages/render/src/river-rapids` -> `Checked 8 files`
   - `pnpm --filter @arcward/render run typecheck` -> `tsc --noEmit` PASS (`0` errors)
3. **Unit, Parity & Speedup Tests (`pnpm --filter @arcward/render exec vitest run --project node src/river-rapids`):**
   - `2 passed (2)` files, `9 passed (9)` tests (`1.20s`)
   - `wasm.test.ts` (`measureBudget()`):
     - **Warm:** WASM **`0.00115 ms`** vs TS **`0.00181 ms`** (**`1.57x`** faster, `> 1.2x` required)
     - **Cold:** WASM **`0.0210 ms`** vs TS **`0.0272 ms`** (**`1.30x`** faster, `> 1.2x` required)
4. **Full `@arcward/render` Node Suite, Repo Checks, Web Build & IP Gate:**
   - `pnpm --filter @arcward/render exec vitest run --project node` -> **`271 passed (271)`** files, **`1,677 passed (1,677)`** tests (`12.94s`)
   - `node tools/check/src/cli.ts` -> **`17/17` checks passed**
   - `pnpm --filter @arcward/web run build` -> PASS (`1.21s`)
   - `#8544` IP regex check on `packages/render/src/river-rapids` -> `0` matches
