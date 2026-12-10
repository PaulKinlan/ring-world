# 2026-12-09 — WAT/WASM Kernel for `@arcward/render` `diamond-dust` (`#736`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`worldgen-terrain`)
- **Branch:** `antigravity/perf-wasm-render-diamond-dust-kernel` (off `origin/main` `f8d44235`)
- **Scope:** `packages/render/src/diamond-dust/wasm/` + minimal hot-path wiring in `packages/render/src/diamond-dust/placement.ts` (`0` edits to `pass.ts`, `diamond-dust.wgsl`, `pass.browser.test.ts`, `index.ts`, or `packages/core`).

## Summary of Changes

1. **Zero-import 1-page WAT/WASM alpine volume & crystal kernel (`packages/render/src/diamond-dust/wasm/`):**
   - `diamond-dust-kernel.wat` -> `diamond-dust-kernel.wasm` (**`2,862 B <= 4,096 B`**) with **0 imports**, static 1-page memory `(memory (export "mem") 1 1)`, and zero `memory.grow` ops.
   - `bytes.ts` encodes the binary in Base64, decoded in `runtime.ts` via pure-JS `Int16Array(128)` `B64_LUT` (`0` `atob`/`Buffer`, clean `ArrayBuffer`).
   - `scanSyntheticVolume` executes the full `7 x 7` near-camera alpine volume scan (`50` max probes), Option B window strip exclusion (`radiusM = 12` margin), `syntheticHeightAt` evaluation, and deterministic 4-crystal-per-cell seeding (up to `192` crystals) directly in static WASM memory.
   - `packInstances` executes wrap-safe distance attenuation and packs visible crystal `f32` instances into linear memory with zero per-frame heap allocations.
2. **Placement wiring (`packages/render/src/diamond-dust/placement.ts`):**
   - Dispatches cold default-sampler (`syntheticHeightAt`) volume scans to `scanSyntheticVolume` and all warm (`cacheHit === true`) + custom-sampler crystal packs to `packInstances`, keeping `crystalF64` synchronized cleanly across `DiamondDustScratch` instances.
   - Preserves bit-exact pure-TS fallback when `WebAssembly` is unavailable or disabled.

## Verification & Measurements

- `node packages/render/src/diamond-dust/wasm/build.ts --check`: `diamond-dust-kernel.wasm` = **`2,862 B`** (`<= 4,096 B`).
- `pnpm exec biome check --write packages/render/src/diamond-dust/`: `Checked 8 files`, 0 errors.
- `pnpm --filter @arcward/render exec tsc --noEmit`: 0 errors.
- `pnpm --filter @arcward/render exec vitest run --project node src/diamond-dust/`: `2/2` files, `7/7` passed (`0`-ULP `Uint32Array` bit-exact parity across alpine ridges, seam wraparound, Option B banded cylinders, warm lowland skips, custom/NaN samplers, and missing/throwing `WebAssembly` fallbacks).
  - `@arcward/perfkit` `measureBudget`:
    - **Warm (`cacheHit = true`):** WASM = **`0.76 us`** vs TS = **`5.54 us`** -> **`7.34x` speedup** (budget `0.05 ms` / 10x CI cap `0.5 ms`).
    - **Cold (`cacheHit = false`, alternating 16 m cell rebuild):** WASM = **`10.57 us`** vs TS = **`21.43 us`** -> **`2.03x` speedup** (budget `0.5 ms` / 10x CI cap `5.0 ms`).
- `pnpm --filter @arcward/render exec vitest run --project node`: `266/266` files, `1,642/1,642` passed.
- `node tools/check/src/cli.ts`: `17/17` repo checks passed.
- `pnpm --filter @arcward/tool-check test`: `10/10` files (`68/68` tests) passed.
- `pnpm --filter @arcward/web run build`: built cleanly (`905ms`).
