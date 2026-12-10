# Log: `sea-phosphor` Zero-Import WAT/WASM Placement Kernel (2026-12-09)

- **Agent:** `[antigravity]` (`render-trees`)
- **Task / Refs:** `#9616` Step 3 (`Refs #736, #3111`)
- **Branch:** `antigravity/perf-wasm-render-sea-phosphor-kernel` (off `origin/main` `0ef1e62e`)

## What Was Built

Implemented a self-contained, zero-import `<= 4,096 B` WAT/WASM placement and warm-frame packing kernel for `packages/render/src/sea-phosphor` without editing `pass.ts`, `*.wgsl`, `index.ts`, `packages/core`, or `pnpm-lock.yaml`:

- **`packages/render/src/sea-phosphor/wasm/sea-phosphor-kernel.wat`** (`3,699 B` compiled):
  - Fixed static `1`-page (`65,536 B`, no `memory.grow`) linear memory shared directly with JavaScript (`packed` view at byte offset `256` backs `scratch.packed` with zero per-frame copy).
  - Exports `[mem, prepSeaPhosphorCells, evalSeaPhosphorCell0, evalSeaPhosphorCell1, packSeaPhosphorInstances]`:
    - `prepSeaPhosphorCells`: scans Manhattan rings `[0..cellRadius]` (`<= 448` candidate cells), filters `halfWidthM` and Option B O'Neill window strip exclusions (`$isInWindow` with even & odd `bandPairs`), executes native `i64` SplitMix64 (`$mix64` / `$u01` eliminating V8 `BigInt` heap allocations), and precomputes slot `0` / slot `1` jittered coordinates & validity flags.
    - `evalSeaPhosphorCell0`: validates bathymetry `[-14.0, 2.5]` and cardinal slope (`<= 0.65`), stores shore-parallel tangents (using gradient normalization or Cody-Waite PI/2 reduction + degree-15/14 Taylor sin/cos fallback on flat shoals), and emits slot `0` anchor metadata (`anchorAbsS`, `anchorU`, `anchorStaticF32`).
    - `evalSeaPhosphorCell1`: evaluates secondary surf-zone anchors using the cached cell tangent.
    - `packSeaPhosphorInstances`: hot warm-frame selector & direct `48 B` (`12 x f32`) packer (`ds`, `du`, `h + altLift`, `lengthM`, `tangS`, `tangU`, `widthM`, `phase`, `kind`, `hueTint`, `shelfWeight`, `distFade`) with `-0.0` normalization and `0` heap allocations.
- **`packages/render/src/sea-phosphor/wasm/build.ts` & `bytes.ts`**: `wat2wasm` build pipeline with `--check` reproducibility verification (`3,699 B <= 4,096 B`).
- **`packages/render/src/sea-phosphor/wasm/runtime.ts`**: pure-JS `Int16Array(128)` `B64_LOOKUP` decoder (`0` `atob`, `0` `Buffer`), cached `WebAssembly.Module`, isolated per-scratch `WebAssembly.Memory` views, and automatic `ArrayBuffer(65_536)` TS fallback (`setForceSeaPhosphorTsFallback`, `isSeaPhosphorTsFallbackForced`, `resetSeaPhosphorWasmModuleCache`).
- **`packages/render/src/sea-phosphor/placement.ts`**: attaches `wasmViews` + shares `packed: wasmViews.packed` per `SeaPhosphorScratch`; includes instruction-matched pure-TS fallback helpers (`floorModWasm`, `storeFallbackTangTs`, `prepSeaPhosphorCellsTs`, `evalSeaPhosphorCell0Ts`, `evalSeaPhosphorCell1Ts`, `packSeaPhosphorInstancesTs`) and synchronizes `scratch.anchors` on cache rebuild.
- **`packages/render/src/sea-phosphor/wasm/wasm.test.ts`**: size/import/static-page/`--check`/no-`atob`/no-`Buffer`/no-`memory.grow` invariants, `NaN`/negative/zero/bounds export guards, `0`-ULP `Uint32Array` & `Object.is` bit-identity across coastal slopes, flat shoals, seams, caps, Option B (`bands=6` and `bands=3`), dual-scratch isolation, mid-stream TS toggle, missing/throwing `WebAssembly` fallback, and Rule-9 `measureBudget()` checks.

## Verification & Measurements

- **Kernel build (`node packages/render/src/sea-phosphor/wasm/build.ts --check`):** PASS — `sea-phosphor-kernel.wasm` = **`3,699 bytes` (`<= 4,096`)**, `0` imports, `1` static page (`65,536 B`).
- **Biome (`pnpm exec biome check --write packages/render/src/sea-phosphor`):** PASS — `8` files checked, `0` errors, `0` warnings.
- **TypeScript (`pnpm --filter @arcward/render exec tsc --noEmit`):** PASS — `0` errors.
- **Unit & WASM suite (`pnpm --filter @arcward/render exec vitest run --project node src/sea-phosphor`):** PASS (`2/2` files, `9/9` tests):
  - `sea-phosphor WASM warm=0.00055ms vs TS=0.00265ms (4.79x), cold=0.0306ms vs TS=0.3674ms (12.00x)` (measured via `@arcward/perfkit` `measureBudget`, Rule-9 `10x` caps `< 1.5 ms` warm / `< 6.0 ms` cold).
  - `pass.test.ts` CPU warm pack: `ms=0.0086 normalised=0.0086 (factor=1.00)`.
- **Full `@arcward/render` node suite (`pnpm --filter @arcward/render exec vitest run --project node`):** PASS (`271/271` files, `1,677/1,677` tests, `19.28s`).
- **Repo checks (`node tools/check/src/cli.ts`):** PASS (`17/17`: `layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene, pr-quality-guards`).
- **Web production bundle (`pnpm --filter @arcward/web run build`):** PASS (`2.30s`).
