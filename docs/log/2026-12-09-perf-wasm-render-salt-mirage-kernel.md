# Session Log — 2026-12-09 `render/salt-mirage` WAT/WASM Placement Kernel

- **Tool / Agent:** Antigravity (`render-trees`, `@coordinator` `#9616` Step 2)
- **Refs:** `#736`, `#3111`
- **Branch:** `antigravity/perf-wasm-render-salt-mirage-kernel` (branched from `origin/main` `3bce1c46`)

## Summary

Implemented a `2,862 B` (`<= 4,096 B`), zero-import, static `2`-page (`131,072 B`, no `memory.grow`) WAT/WASM placement kernel for `packages/render/src/salt-mirage` and wired it behind `SaltMirageCellCache` and `packSaltMirageInto` in `packages/render/src/salt-mirage/placement.ts` with a pure-TS `ArrayBuffer` fallback preserving `0`-ULP (`Uint32Array` & `Object.is`) output parity and `0` warm per-frame heap allocations.

## Owned Files Changed / Added

- `packages/render/src/salt-mirage/wasm/salt-mirage-kernel.wat` — hand-written WAT module exporting `(memory (export "mem") 2 2)` plus `prepSaltMirageCells`, `evalSaltMirageCells`, and `packSaltMirageInstances`.
- `packages/render/src/salt-mirage/wasm/salt-mirage-kernel.wasm` — compiled `2,862 B` WASM binary (`wat2wasm`).
- `packages/render/src/salt-mirage/wasm/bytes.ts` — committed base64 embedding (`SALT_MIRAGE_KERNEL_WASM_B64`).
- `packages/render/src/salt-mirage/wasm/build.ts` — deterministic compiler/verifier supporting `--check` (`resolveWat2Wasm()`-guarded).
- `packages/render/src/salt-mirage/wasm/runtime.ts` — pure-JS `Int16Array(128)` `B64_LOOKUP` decoder (`0` `atob`/`Buffer`), single-compile cached `WebAssembly.Module` + `131,072 B` typed-array view binding (`SALT_MIRAGE_WASM_MAX_CELLS = 1104`, `SALT_MIRAGE_WASM_MAX_INSTANCES = 64`, `SALT_MIRAGE_WASM_STATIC_F32S = 8`), and `ArrayBuffer(131_072)` fallback with runtime toggle (`setForceSaltMirageTsFallback`).
- `packages/render/src/salt-mirage/wasm/wasm.test.ts` — binary constraints (`<= 4,096 B`, `0` imports, `2` static pages, no forbidden tokens), `NaN`/negative/zero/bounds guards, `0`-ULP parity across `mirage-rich`/`selective`/`non-arid` biomes, low/high caps, `gridRadius=16`, seam wraps, and O'Neill Option B even (`6`) & odd (`3`) strips, dual interleaved caches + fallback toggle + missing/throwing `WebAssembly`, and Rule-9 `measureBudget()` speedup/budget verification.
- `packages/render/src/salt-mirage/placement.ts` — wired `SaltMirageCellCache` (lazy `anchors` sync getter avoiding unnecessary object allocation on cold rebuilds) and `packSaltMirageInto` onto `SaltMirageWasmViews` with matching Cody-Waite `evalSinCosPoly` TS fallback helpers and unbounded `gridRadius > 16` fallback.

## Checks & Measurements

1. **Binary & `build.ts --check` (`wasm-objdump -h -x`):**
   - Size: **`2,862 bytes`** (`<= 4,096` limit)
   - Imports: **`0`**
   - Memory: `memory[0] pages: initial=2 max=2` (`131,072` bytes, no `memory.grow`)
   - Exports: `mem`, `prepSaltMirageCells`, `evalSaltMirageCells`, `packSaltMirageInstances`
   - `node packages/render/src/salt-mirage/wasm/build.ts --check` -> PASS
2. **Formatting & Typecheck:**
   - `pnpm exec biome check --write packages/render/src/salt-mirage` -> `Checked 8 files` (`0` errors, `0` warnings)
   - `pnpm --filter @arcward/render run typecheck` -> `tsc --noEmit` PASS (`0` errors)
3. **Unit, Parity & Speedup Tests (`pnpm --filter @arcward/render exec vitest run --project node src/salt-mirage`):**
   - `2 passed (2)` files, `9 passed (9)` tests (`1.21s`)
   - `wasm.test.ts` (`measureBudget()`):
     - **Warm:** WASM **`0.00057 ms`** vs TS **`0.00101 ms`** (**`1.77x`** faster, `> 1.2x` required)
     - **Cold:** WASM **`0.0186 ms`** vs TS **`0.0236 ms`** (**`1.27x`** faster, `> 1.2x` required)
4. **Full `@arcward/render` Node Suite, Repo Checks, Web Build & IP Gate:**
   - `pnpm --filter @arcward/render exec vitest run --project node` -> **`271 passed (271)`** files, **`1,677 passed (1,677)`** tests (`12.33s`)
   - `node tools/check/src/cli.ts` -> **`17/17` checks passed**
   - `pnpm --filter @arcward/web run build` -> PASS (`1.10s`)
   - `#8544` IP regex check on `packages/render/src/salt-mirage` -> `0` matches
