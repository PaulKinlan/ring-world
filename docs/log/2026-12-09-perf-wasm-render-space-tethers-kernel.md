# Session Log: Space-Tethers WASM Placement Kernel (`#736`, `#2832`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`ui-craft`)
- **Branch:** `antigravity/perf-wasm-render-space-tethers-kernel`
- **Scope (`owns`):** `packages/render/src/space-tethers/wasm/*`, hook in `packages/render/src/space-tethers/placement.ts`, and this session log (`0` edits to `pass.ts`, `*.wgsl`, `mesh.ts`, `index.ts`, `public.ts`, `packages/core`, lockfile, or workflows).

## What was built
1. **Hand-written WAT kernel (`packages/render/src/space-tethers/wasm/tethers-kernel.wat`):**
   - `<= 4,096 B` compiled (`2,499 B`), `0` WASM imports, static `1`-page (`65,536 B`, `0` `memory.grow`) linear memory.
   - Implements `prepareCells` (`i64` Great-Ringworld `wrappedCellS`, cell-distance culling, deterministic `Murmur3/xorshift` cell hashes, and Option B O'Neill glass window-strip + `60 m` margin exclusion), `commitAnchor` (highland anchor elevation/hub/Open-Ringworld span & tint commitment), and `packVisible` (`deltaAlong` tile+subtile wrap math, `smoothstep` near/far distance fades, and top-K (`<= 24`) insertion sort into `OUT_INSTANCES`).
2. **Deterministic builder (`packages/render/src/space-tethers/wasm/build.ts` + `bytes.ts` + `tethers-kernel.wasm`):**
   - Compiles `.wat` -> `.wasm` with `wat2wasm`, validates `WebAssembly.validate`, enforces `0` imports and `<= 4,096 B`, emits `SPACE_TETHERS_KERNEL_WASM_B64`, and supports `--check`.
3. **Pure-JS `B64_LUT` runtime & hook (`packages/render/src/space-tethers/wasm/runtime.ts`, `packages/render/src/space-tethers/placement.ts`):**
   - Decodes bytes without `atob`/`Buffer`, manages `ownerScratch` across interleaved `SpaceTethersPackScratch` instances, calls `groundSampler` with exact short-circuit center/cardinal call order on cold misses, and falls back cleanly to pure TS when `WebAssembly` is missing, blocked by CSP, or inputs hit limits.
4. **Tests (`packages/render/src/space-tethers/wasm/wasm.test.ts`):**
   - Verifies binary size (`2,499 B <= 4,096 B`), `0` imports, `1` static page, `build.ts --check`, `0`-ULP `Uint32Array` bitwise + exact `groundSampler` call sequence parity across Great Ringworld (`942,477,796,076 m`), wrap seams, O'Neill Option A (`bands: 1`) and Option B (`bands: 6` and `3`), warm cache hits (`0` sampler calls) across interleaved scratches, missing/throwing `WebAssembly` fallback, `NaN`/`±Infinity`/`-0`, and Rule-9 `measureBudget` (`10x` `normalisedMs`).

## Verification & Measurements
- `node packages/render/src/space-tethers/wasm/build.ts --check`: passed (`tethers-kernel.wasm: 2499 bytes (<= 4096)`).
- `pnpm --filter @arcward/render exec vitest run --project node src/space-tethers/`: `2` test files (`11` tests) passed:
  - `[space-tethers wasm warm perf] 200x pack`: `ms=0.5939ms` (`norm=0.5939ms`, `perFrame=0.0030ms`, `factor=1.00`, budget `< 5.0 ms`, Rule-9 CI assert `< 50.0 ms`).
  - `[space-tethers wasm cold perf] 1x cold cell scan`: `ms=0.2301ms` (`norm=0.2301ms`, `factor=1.00`, budget `< 5.0 ms`, Rule-9 CI assert `< 50.0 ms`).
  - `[space-tethers cpu perf] 200x encode()`: `ms=0.8188ms` (`norm=0.8188ms`, `perFrame=0.0041ms`, `visible=24`, `factor=1.00`, Rule-9 CI assert `< 50.0 ms`).
- `pnpm exec biome check --write` on touched files, `pnpm --filter @arcward/render exec tsc --noEmit`, `node tools/check/src/cli.ts`, and `pnpm --filter @arcward/web run build`: verified green before push.
