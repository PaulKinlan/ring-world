# 2026-12-09 — WAT/WASM Kernel for `@arcward/render` `coastal-surf` (`#736`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`worldgen-terrain`)
- **Branch:** `antigravity/perf-wasm-render-coastal-surf-kernel-w56` (off `origin/main` `f8d44235`)
- **Scope:** `packages/render/src/coastal-surf/wasm/` + minimal hot-path wiring in `packages/render/src/coastal-surf/placement.ts` (`0` edits to `pass.ts`, `coastal-surf.wgsl`, `pass.browser.test.ts`, `index.ts`, or `packages/core`).

## Summary of Changes

1. **Zero-import 1-page WAT/WASM shoreline & instance kernel (`packages/render/src/coastal-surf/wasm/`):**
   - `coastal-surf-kernel.wat` -> `coastal-surf-kernel.wasm` (**`3,283 B <= 4,096 B`**) with **0 imports**, static 1-page memory `(memory (export "mem") 1 1)`, and zero `memory.grow` ops.
   - `bytes.ts` encodes the binary in Base64, decoded in `runtime.ts` via pure-JS `Int16Array(128)` `B64_LUT` (`0` `atob`/`Buffer`, clean `ArrayBuffer`).
   - `scanSyntheticShoreline` executes the entire `31 x 31` wrap-safe shoreline probe scan, Option B strip exclusion, 5-point height gradient refinement, and 96-slot insertion sort directly in WASM linear memory when using the default `syntheticHeightRaw` terrain sampler.
   - `packInstances` transforms up to `96` cached anchors into up to `192` packed `f32` instances (breaking surf ribbon + rising spray mist plume) in static linear memory with zero per-frame allocations.
2. **Placement wiring (`packages/render/src/coastal-surf/placement.ts`):**
   - Dispatches cold default-sampler shoreline cache rebuilds to `scanSyntheticShoreline` and all warm (`cacheHit === true`) + custom-sampler instance packing to `packInstances`, syncing per-scratch `anchorF64` cleanly when switching scratch instances.
   - Preserves bit-exact pure-TS fallback when `WebAssembly` is unavailable or disabled.

## Verification & Measurements

- `node packages/render/src/coastal-surf/wasm/build.ts --check`: `coastal-surf-kernel.wasm` = **`3,283 B`** (`<= 4,096 B`).
- `pnpm exec biome check --write packages/render/src/coastal-surf/`: `Checked 8 files`, 0 errors.
- `pnpm --filter @arcward/render exec tsc --noEmit`: 0 errors.
- `pnpm --filter @arcward/render exec vitest run --project node src/coastal-surf/`: `2/2` files, `8/8` passed (`0`-ULP `Uint32Array` bit-exact parity across live shorelines, seam wraparound, Option B banded cylinders, custom/NaN samplers, fast-skips, and missing/throwing `WebAssembly` fallbacks).
  - `@arcward/perfkit` `measureBudget`:
    - **Warm (`cacheHit = true`):** WASM = **`0.69 us`** vs TS = **`0.96 us`** -> **`1.40x` speedup** (budget `0.05 ms` / 10x CI cap `0.5 ms`).
    - **Cold (`cacheHit = false`, alternating 48 m cell rebuild):** WASM = **`0.2265 ms`** vs TS = **`0.3776 ms`** -> **`1.67x` speedup** (budget `1.0 ms` / 10x CI cap `10.0 ms`).
- `pnpm --filter @arcward/render exec vitest run --project node`: `266/266` files, `1,642/1,642` passed.
- `node tools/check/src/cli.ts`: `17/17` repo checks passed.
- `pnpm --filter @arcward/tool-check test`: `10/10` files (`68/68` tests) passed.
- `pnpm --filter @arcward/web run build`: built cleanly (`1.08s`).
