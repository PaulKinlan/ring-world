# Session Log — 2026-12-09 `render/sea-smoke` WAT/WASM Placement Kernel

- **Tool / Agent:** Antigravity (`render-trees`, `@coordinator` `#9527` Step 2)
- **Refs:** `#736`, `#3111`
- **Branch:** `antigravity/perf-wasm-render-sea-smoke-kernel` (branched from `4766e693`, clean merge check vs latest `origin/main` `44822acf`)

## Summary

Implemented a `2,861 B` (`<= 4,096 B`), zero-import, static `2`-page (`131,072 B`, no `memory.grow`) WAT/WASM placement kernel for `packages/render/src/sea-smoke` and wired it behind `SeaSmokeCellCache` and `packSeaSmokeInto` in `packages/render/src/sea-smoke/placement.ts` with a pure-TS `ArrayBuffer` fallback preserving `0`-ULP (`Uint32Array` & `Object.is`) output parity and `0` warm per-frame heap allocations.

## Owned Files Changed / Added

- `packages/render/src/sea-smoke/wasm/sea-smoke-kernel.wat` — hand-written WAT module exporting `(memory (export "mem") 2 2)` plus `prepSeaSmokeCells`, `evalSeaSmokeCell`, and `packSeaSmokeInstances`.
- `packages/render/src/sea-smoke/wasm/sea-smoke-kernel.wasm` — compiled `2,861 B` WASM binary (`wat2wasm --enable-all --no-debug-names`).
- `packages/render/src/sea-smoke/wasm/bytes.ts` — committed base64 embedding (`SEA_SMOKE_KERNEL_WASM_B64`).
- `packages/render/src/sea-smoke/wasm/build.ts` — deterministic compiler/verifier supporting `--check` (`resolveWat2Wasm()`-guarded).
- `packages/render/src/sea-smoke/wasm/runtime.ts` — pure-JS `Int16Array(128)` `B64_LOOKUP` decoder (`0` `atob`/`Buffer`), single-compile cached `WebAssembly.Module` + `131,072 B` typed-array view binding (`SEA_SMOKE_WASM_MAX_CELLS = 1104`, `SEA_SMOKE_WASM_MAX_INSTANCES = 128`, `SEA_SMOKE_WASM_INSTANCE_FLOATS = 12`, `SEA_SMOKE_WASM_STATIC_F32S = 9`), and `ArrayBuffer(131_072)` fallback with runtime toggle (`setForceSeaSmokeTsFallback`).
- `packages/render/src/sea-smoke/wasm/wasm.test.ts` — binary constraints (`<= 4,096 B`, `0` imports, `2` static pages, no forbidden tokens), `NaN`/negative/zero/bounds guards, `0`-ULP parity across polar & selective biomes, low/high instance caps, `gridRadius=16`, seam wraps, and O'Neill Option B even/odd strips, dual interleaved caches + fallback toggle + missing/throwing `WebAssembly`, and Rule-9 `measureBudget()` speedup/budget verification.
- `packages/render/src/sea-smoke/placement.ts` — hooked `SeaSmokeCellCache` and `packSeaSmokeInto` onto `SeaSmokeWasmViews` with matching pure-TS fallback helpers and zero-alloc `syncSeaSmokePool` sync for callers inspecting `cache.anchors`.

## Checks & Measurements

1. **Binary & `build.ts --check` (`wasm-objdump -h -x`):**
   - Size: **`2,861 bytes`** (`<= 4,096` limit)
   - Imports: **`0`**
   - Memory: `memory[0] pages: initial=2 max=2` (`131,072` bytes, no `memory.grow`)
   - Exports: `mem`, `prepSeaSmokeCells`, `evalSeaSmokeCell`, `packSeaSmokeInstances`
   - `node packages/render/src/sea-smoke/wasm/build.ts --check` -> PASS
2. **Formatting & Typecheck:**
   - `pnpm exec biome check --write packages/render/src/sea-smoke` -> `Checked 8 files`
   - `pnpm --filter @arcward/render run typecheck` -> `tsc --noEmit` PASS (`0` errors)
3. **Unit, Parity & Speedup Tests (`pnpm --filter @arcward/render exec vitest run --project node src/sea-smoke`):**
   - `2 passed (2)` files, `9 passed (9)` tests (`1.22s`)
   - `pass.test.ts`: `[sea-smoke] warm CPU packSeaSmokeInto = 0.0120 ms/frame (budget 0.20 ms)`
   - `wasm.test.ts` (`measureBudget()`):
     - **Warm:** WASM **`0.00060 ms`** vs TS **`0.00537 ms`** (**`9.00x`** faster, `> 1.2x` required)
     - **Cold:** WASM **`0.0535 ms`** vs TS **`0.0908 ms`** (**`1.70x`** faster, `> 1.2x` required)
4. **Full `@arcward/render` Node Suite, Repo Checks, Web Build & IP Gate:**
   - `pnpm --filter @arcward/render exec vitest run --project node` -> **`261 passed (261)`** files, **`1,615 passed (1,615)`** tests
   - `node tools/check/src/cli.ts` -> **`17/17` checks passed** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene, pr-quality-guards`)
   - `pnpm --filter @arcward/web run build` -> PASS (`1.02s`)
   - `#8544` IP regex check on `packages/render/src/sea-smoke` -> `0` matches
