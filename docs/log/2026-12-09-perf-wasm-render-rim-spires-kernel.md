# Session Log: Rim-Spires WASM Placement Kernel (`#736`, `#2833`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`ui-craft`)
- **Branch:** `antigravity/perf-wasm-render-rim-spires-kernel`
- **Scope (`owns`):** `packages/render/src/rim-spires/wasm/*`, hook in `packages/render/src/rim-spires/placement.ts`, and this session log (`0` edits to `pass.ts`, `*.wgsl`, `mesh.ts`, `index.ts`, `public.ts`, `packages/core`, lockfile, or workflows).

## What was built
1. **Hand-written WAT kernel (`packages/render/src/rim-spires/wasm/spires-kernel.wat`):**
   - `<= 4,096 B` compiled (`1,429 B`), `0` WASM imports, static `1`-page (`65,536 B`, `0` `memory.grow`) linear memory.
   - Implements `packSpires` scanning spinward (`+W/2`) and antispinward (`-W/2`) rim sectors nearer-wall-first with `i64` circumferential `cs` wrap, exact `even`-cell dedup (`dsCell === spanCells`), `deltaAlong`, close-keep + horizontal FOV cone culling, deterministic spire hashes, buttress/spill-mountain geometry scaling, stratospheric cloud-shelf caps, aerial-perspective haze reference, and `OUT_COUNTS[2]` + `OUT_INSTANCES[128 * 16]` packing.
2. **Deterministic builder (`packages/render/src/rim-spires/wasm/build.ts` + `bytes.ts` + `spires-kernel.wasm`):**
   - Compiles `.wat` -> `.wasm` with `wat2wasm`, enforces `WebAssembly.validate`, `0` imports, and `<= 4,096 B`, emits `RIM_SPIRES_KERNEL_WASM_B64`, and supports `--check`.
3. **Pure-JS `B64_LUT` runtime & hook (`packages/render/src/rim-spires/wasm/runtime.ts`, `packages/render/src/rim-spires/placement.ts`):**
   - Decodes embedded bytes without `atob`/`Buffer`, dispatches `packRimSpiresWasm(...)` from `packRimSpiresInto`, and preserves the complete pure-TS path as automatic fallback.
4. **Tests (`packages/render/src/rim-spires/wasm/wasm.test.ts`):**
   - Verifies binary size (`1,429 B <= 4,096 B`), `0` imports, `1` static page, `build.ts --check`, `0`-ULP `Uint32Array` bitwise + `outResult` split-count parity across Niven Great Ringworld (`~9.6e11 m`), wrap seams, airless/hazy atmospheres, even-sector rings, custom `cap`, missing/throwing `WebAssembly` fallbacks, `NaN`/`±Infinity`/`-0`, and Rule-9 `measureBudget` (`10x` `normalisedMs`).

## Verification & Measurements
- `node packages/render/src/rim-spires/wasm/build.ts --check`: passed (`spires-kernel.wasm: 1429 bytes (<= 4096)`).
- `pnpm --filter @arcward/render exec vitest run --project node src/rim-spires/`: `2` test files (`9` tests) passed:
  - `[rim-spires wasm perf] 200x pack`: `ms=0.2609ms` (`norm=0.2609ms`, `perFrame=0.0013ms`, `count=30`, `factor=1.00`, budget `< 5.0 ms`, Rule-9 CI assert `< 50.0 ms`).
  - `[rim-spires] CPU pack`: `ms=0.0542ms`, `normalised=0.0172ms` (`factor=3.62`).
- `pnpm exec biome check --write` (`5` files), `pnpm --filter @arcward/render exec tsc --noEmit`, `node tools/check/src/cli.ts` (`16/16` checks), and `pnpm --filter @arcward/web run build` (`1.17s`): all passed.
