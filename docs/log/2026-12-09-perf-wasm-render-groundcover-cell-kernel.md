# 2026-12-09 — `perf-wasm-render-groundcover-cell-kernel`

- **Agent:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/perf-wasm-render-groundcover-cell-kernel` (from `origin/main` `5b5ec9f7`)
- **Refs:** `#736`
- **Owns:**
  - `packages/render/src/groundcover/wasm/{cell-kernel.wat,cell-kernel.wasm,build.ts,bytes.ts,runtime.ts,wasm.test.ts}`
  - `packages/render/src/groundcover/cell.ts`
  - `docs/log/2026-12-09-perf-wasm-render-groundcover-cell-kernel.md`

## Implementation

1. **Zero-import WAT/WASM kernel (`packages/render/src/groundcover/wasm/cell-kernel.wat`, `4,013 B <= 4,096 B`):**
   - `WebAssembly.Module.imports(mod).length === 0`, static `5`-page (`327,680 B`) linear memory with zero `memory.grow`, built via `src/groundcover/wasm/build.ts` (`wat2wasm`) into `cell-kernel.wasm` and `bytes.ts`.
   - Exports exact 32-bit integer hashing (`hashU32`, `hashCell2D`, `hashBatch`), smooth macro clump noise (`clumpNoise`), outer-25% distance fade (`fade`), mean-preserving density (`density`), pitched view-cone culling (`outCone`, `coneBatch`), fused patch density/fade (`patchBatch`), full habitat+cell sample batches (`cellBatch` in 2,048-cell chunks), and Dekker-exact `fmod` + `deltaAlong` + ring/grid framing batches (`frameBatch` in 512-frame chunks).
   - Non-trapping `$toTruncI32` and finite (`x - x == 0`) guards ensure `NaN`, `+-Infinity`, and `-0` match pure TS bit-for-bit without trapping.
2. **Synchronous runtime & `atob`-free decode (`packages/render/src/groundcover/wasm/runtime.ts`):**
   - `decodeGroundcoverCellWasmBase64` uses a `B64_LUT` table (`atob`-free).
   - Lazy `WebAssembly.Module` + `WebAssembly.Instance(mod, {})` initialization with transparent automatic pure-TS fallback when `WebAssembly === undefined` or dynamic compilation is disabled.
3. **`packages/render/src/groundcover/cell.ts` integration:**
   - Preserved all existing constants and scalar exports while sharing `computeFrustumSectorBounds` cleanly with `computeGridFrameInto` and normalizing `evalCellSample` distance `Math.sqrt(dx * dx + dy * dy)` (with overflow `Math.hypot` fallback) for `0`-ULP WASM parity.
   - Added chunked WASM-backed batch exports with pure-TS fallback: `hashCell2DBatchInto`, `outsideViewConeBatchInto`, `evalClumpDensityFadeBatchInto`, `evalCellSampleBatchInto`, and `computeGridFrameBatchInto`.

## Measurements & Parity (`wasm.test.ts`)

- **`0`-ULP parity (`Object.is === true` / `Uint32Array` bitwise):**
  - Verified against pure TS across scalar hashes, `clumpNoise`, `fade`, `density`, `outCone`, `4,096+` cell batches (`hashBatch`, `coneBatch`, `patchBatch`, `cellBatch`), and `1,024+` frame batches (`frameBatch` across standard/great `9.6e11 m`/compact rings, wrap seams, high speed `> 50 m/s`, `-0`, `NaN`, `+-Infinity`).
  - Verified transparent pure-TS fallback under `WebAssembly === undefined`.
- **Batch Speedup (`@arcward/perfkit` `measureBudget`, Node on M-series Mac):**
  - `evalClumpDensityFadeBatchInto(8192)`: **`0.153 ms` (`norm=0.103 ms`) vs `1.279 ms` TS (`8.4x` speedup)**.
  - `evalCellSampleBatchInto(4096)`: **`0.230 ms` (`norm=0.230 ms`) vs `0.810 ms` TS (`3.5x` speedup)**.
  - `computeGridFrameBatchInto(1024)`: **`0.358 ms` (`norm=0.358 ms`) vs `0.572 ms` TS (`1.6x` speedup)**.

## Verification

- `node packages/render/src/groundcover/wasm/build.ts --check` (`4013 bytes <= 4096`), `biome check`, `@arcward/render tsc --noEmit`, `vitest run --project node src/groundcover/` (`5/5` files, `31/31` tests, `2.10s`), `node tools/check/src/cli.ts`, and `pnpm --filter @arcward/web run build` (`1.06s`) all pass cleanly.
