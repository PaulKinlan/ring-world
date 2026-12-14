# Fix hardcoded WASM counts breaking `pnpm bench:logic` (#6013)

- **Date:** 2026-12-14
- **Tool / Model:** `[antigravity gemini-flash-next]` (`render-trees`)
- **Issue:** `#6013`
- **Branch:** `antigravity/fix-6013-bench-wasm-counts`

## 1. Cause

Two logic benchmark suites under `@arcward/render` and `@arcward/sim` failed after bounded Wave 43–45 WASM kernels and `v128` SIMD upgrades landed on `main`:

1. `packages/render/src/particles-and-wildlife.bench.ts`:
   - `findWasmFiles(SRC_ROOT)` discovers `30` `.wasm` files (after `models/mesh-ops/wasm/mesh-ops-kernel.wasm` landed in `#5855` / `#5861`), failing `expect(files.length).toBe(29)` at line 126.
   - Downstream assertions in the same test also hardcoded `totalPages === 167` (now `171`, +`4` initial / `256` max pages from `mesh-ops-kernel.wasm`) and `simdCount === 2` (now `5` `.wat` files using `v128`: `atmosphere-hifi/wasm/luts-kernel.wat`, `models/glb-wasm/glb-kernel.wat`, `models/mesh-ops/wasm/mesh-ops-kernel.wat`, `models/wasm/cull-pack-kernel.wat`, `shadows/wasm/cascades-kernel.wat`).
2. `packages/sim/src/movement-and-world.bench.ts`:
   - `discoverAllSimWasmFiles(SRC_DIR)` discovers `24` `.wasm` files (after `digging/wasm/dig-sdf-kernel.wasm` landed in `#5878` / `#5887`), failing `expect(discovered).toHaveLength(23)` at line 328.

## 2. Fix

Following the dynamic-discovery pattern established in `packages/sim/src/sim-tick.bench.ts` (`#5865` / `#5882`):

- **`packages/render/src/particles-and-wildlife.bench.ts`:**
  - Derived `EXPECTED_RENDER_WASM_COUNT = findWasmFiles(SRC_ROOT).length` and asserted `expect(files).toHaveLength(EXPECTED_RENDER_WASM_COUNT)` + `expect(files.length).toBeGreaterThanOrEqual(30)`.
  - Preserved strict zero-unbounded-memory guard (`expect(unboundedCount).toBe(0)`), asserted `expect(totalPages).toBeGreaterThan(0)` and `expect(simdCount).toBeGreaterThanOrEqual(5)`, and formatted task/summary labels dynamically with `${files.length}`.
- **`packages/sim/src/movement-and-world.bench.ts`:**
  - Derived `EXPECTED_SIM_WASM_COUNT = discoverAllSimWasmFiles(SRC_DIR).length`, asserted `expect(discovered).toHaveLength(EXPECTED_SIM_WASM_COUNT)` + `expect(discovered.length).toBeGreaterThanOrEqual(24)`, added explicit `expect(unbounded).toBe(0)`, checked `expect(treeShaken).toBe(TREE_SHAKEN_SIM_WASMS.size)`, and formatted inventory headings/summaries dynamically with `${discovered.length}`.

## 3. Checks & Measurements

- `@arcward/render` (`vitest bench --run --project "node (bench)" src/particles-and-wildlife.bench.ts`): **`2/2` passed** (`1.90 s`), `[render-30-wasm] count=30 raw=79.3KiB pages=171 (10.69MiB total) unbounded=0 simd=5 memGrow=4 allCold=1.038ms instOnly=1.047ms`.
- `@arcward/sim` (`vitest bench --run --project "node (bench)" src/movement-and-world.bench.ts`): **`6/6` passed** (`5.29 s`), `Summary (24 sim WASMs): pages=36 (2.25 MiB), unbounded=0, eagerTopLevelDecode=1, treeShaken=1, coldSum=0.72 ms`.
- Full `pnpm --filter @arcward/tool-bench run bench:logic`: **`suites=32/32 passed`, `tasks=512`, `pairs=159`** (exit code `0`, measured on `deceba7d5`).
