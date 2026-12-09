# Perf Log: `@arcward/worldgen` Model Sites WAT/WASM Kernel (`#736`)

- **Author:** `[antigravity hydrogen-l-tf-high]` (`player-controller`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-wasm-worldgen-models-sites-kernel` (`Refs #736`)

## 1. Changes (`packages/worldgen/src/models/`)

1. **`packages/worldgen/src/models/wasm/sites-kernel.wat`** + **`build.ts`** + **`bytes.ts`** + **`sites-kernel.wasm`**:
   - Hand-written synchronous zero-import WAT/WASM module compiled with `wat2wasm`: **`3,129 B`** (`<= 4,096 B` cap, `WebAssembly.Module.imports(mod).length === 0`, 1 WebAssembly memory page = `65,536 B`).
   - Implements bit-exact xxHash32 (`hash2`, `hash3`), `smoothstep` (preserving IEEE-754 edge subtraction order), `floor_mod_f64`, `settlement_belt_at`, allocation-free 3x3 Voronoi `$dominant_province_cell`, `cluster_chance_at`, `cluster_chance_batch` (up to `1,024` cells), and `tile_candidates_batch` (cell-block scan + cluster layout + `MODEL_SITE_MIN_SPACING_M` spacing rejection + tile-bounds clipping into zero-intermediate-alloc SoA buffers).
2. **`packages/worldgen/src/models/wasm/runtime.ts`** & **`packages/worldgen/src/models/sites.ts`**:
   - Lazy synchronous compilation/instantiation (`new WebAssembly.Module` + `new WebAssembly.Instance(mod, {})`) with `setForceSitesTsFallback` and automatic pure-TS fallback on disabled WebAssembly or out-of-range inputs (`NaN`, `Infinity`, extreme coordinates, degenerate `RingContext`).
   - Wired `settlementBeltAtWasm` into `settlementBeltAt`, `clusterChanceAtWasm` into `clusterChanceAt`, `clusterChanceBatchWasm` into `clusterChanceBatch`, and `tileCandidatesViewWasm` into `modelSitesFor` (avoiding per-cell `ProvinceBlend` and per-candidate heap allocations prior to `standingHeight`).
3. **`packages/worldgen/src/models/wasm/wasm.test.ts`**:
   - Verifies `.wasm` binary size (`<= 4,096 B`), zero imports, base64/disk `Buffer.compare === 0`, `0`-ULP (`Object.is === true`) parity vs pure TS across all `presets`, all 4 `Condition` modes, wrap seams, `NaN`/`-0`/extreme bounds, and `modelSitesFor` levels `0..7`, plus Rule-9 `@arcward/perfkit` `measureBudget` speedups.

## 2. Verification & Measurements (`@arcward/perfkit` `measureBudget`)

- `node packages/worldgen/src/models/wasm/build.ts --check`: `sites-kernel.wasm: 3129 bytes (<= 4096)`, `Buffer.compare === 0`.
- `npx biome check packages/worldgen/src/models docs/log/2026-12-09-perf-wasm-worldgen-models-sites-kernel.md`: clean (`0` errors, `0` warnings).
- `pnpm --filter @arcward/worldgen typecheck`: PASS.
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/models/`: `2/2` files, `18/18` tests PASS:
  - `[sites-wasm] clusterChanceBatch(1024): TS=0.7773ms -> WASM=0.1063ms (7.31x, factor=1.00)` (Rule-9 10x CI ceiling `5.0 ms`)
  - `[sites-wasm] clusterChanceAt(512 scalar): TS=0.3475ms -> WASM=0.0814ms (4.27x, factor=1.00)`
  - `[sites-wasm] modelSitesFor(64x L7): TS=7.0200ms -> WASM=5.5218ms (1.27x, factor=1.00)` (Rule-9 10x CI ceiling `100.0 ms`; includes terrain/water `standingHeight` checks)
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, content-manifest`.
- `pnpm --filter @arcward/web build`: PASS (`1352` modules).
