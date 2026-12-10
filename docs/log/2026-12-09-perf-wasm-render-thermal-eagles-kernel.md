# 2026-12-09 — WAT/WASM placement & instance packing kernel for `thermal-eagles`

- **Agent:** `[antigravity gemini-flash-next]` (`worldgen-terrain`)
- **Task / Refs:** `#9344` Step 2 (`Refs #736, #2219, #3111`)
- **Branch:** `antigravity/perf-wasm-render-thermal-eagles-kernel`

## What changed

- Added a zero-import, `<= 4,096 B` standalone WAT/WASM kernel under `packages/render/src/thermal-eagles/wasm/`:
  - `thermal-eagles-kernel.wat` & compiled `thermal-eagles-kernel.wasm` (`2,918 B <= 4,096 B`, static `(memory (export "mem") 1 1)`, `0` WASM imports, zero `memory.grow` ops).
  - Exports `prepareThermalProbes()`, `buildThermalRecords(probeCount)`, and `packThermalInstances()` covering cell probing geometry, SplitMix64 (`i64` native ops) orbital record generation, O'Neill Option B glass window strip exclusion (`isStrip`), shortest wrapped-s distance filtering, and `96`-instance (`12` floats/instance) packing using cached `tmpDS`/`tmpDU` arrays.
  - `build.ts` & generated `bytes.ts` (`RENDER_THERMAL_EAGLES_KERNEL_WASM_B64`) with `--check` verification.
  - `runtime.ts` implementing lazy synchronous module compilation, pure-JS `Int16Array(128)` `B64_LUT` decoding (`0` `atob`/`Buffer` references), static 1-page TypedArray views, and transparent pure-TS `ArrayBuffer(65_536)` fallback (`WebAssembly === undefined` or throwing `WebAssembly.Module`).
  - `wasm.test.ts` testing binary budget/purity invariants, `--check`, fallback parity, `0`-ULP `Float32Array` bit-exact parity (`Uint32Array`) across generators/Option B bands/seam wraps/low & high caps/dual-scratch isolation/mid-stream TS <-> WASM toggles, and Rule-9 CPU budgets.
- Hooked the runtime into `packages/render/src/thermal-eagles/placement.ts` (`createThermalEaglesScratch`, `packThermalEaglesInto`, finite view guard, TS fallback retained cleanly, zero edits to `pass.ts`, `*.wgsl`, `index.ts`, or `packages/core`).

## Verification & Measurements

- `node packages/render/src/thermal-eagles/wasm/build.ts --check`: PASS (`2918 B <= 4096 B`)
- `pnpm exec biome check --write packages/render/src/thermal-eagles/placement.ts packages/render/src/thermal-eagles/wasm/*.ts`: PASS (`0` fixes needed)
- `pnpm --filter @arcward/render run typecheck`: PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/thermal-eagles/`: PASS (`2/2` files, `12/12` tests)
  - `@arcward/perfkit measureBudget` (`warmN = 100` batch loop for warm cache-hit frames):
    - Single-module run: `warm=4.62 us (norm=0.00462 ms)` vs TS `12.83 us` (**`2.78x`**, real warm budget `< 0.15 ms`, Rule-9 CI 10x cap `1.5 ms`); `cold=90.37 us (norm=0.09037 ms)` vs TS `317.58 us` (**`3.51x`**, real cold budget `< 1.0 ms`, Rule-9 CI 10x cap `10.0 ms`).
    - Full render suite run: `warm=4.58 us (norm=0.00458 ms)` vs TS `13.36 us` (**`2.92x`**); `cold=121.21 us (norm=0.12121 ms)` vs TS `422.67 us` (**`3.49x`**).
- `pnpm --filter @arcward/render exec vitest run --project node`: PASS (`259/259` files, `1,601/1,601` tests)
- `node tools/check/src/cli.ts`: PASS (`17/17` checks)
- `pnpm --filter @arcward/tool-check test`: PASS (`10/10` files, `68/68` tests)
- `pnpm --filter @arcward/web run build`: PASS (`✓ built in 1.13s`)
