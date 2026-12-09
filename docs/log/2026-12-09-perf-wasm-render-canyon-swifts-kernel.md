# Session log: WASM placement kernel for `canyon-swifts` (#3111 / #9112 Step 2)

- **Tool / Model:** Antigravity (`worldgen-terrain`, `[antigravity gemini-flash-next]`)
- **Branch:** `antigravity/perf-wasm-render-canyon-swifts-kernel`
- **Issue / Refs:** `Refs #3111` (Swarm `#9112` Step 2)

## What was done

1. Added zero-import, static 1-page WebAssembly placement kernel `packages/render/src/canyon-swifts/wasm/canyon-swifts-kernel.wat` (`(memory (export "mem") 1 1)`, zero `memory.grow`), exporting `mem`, `prepCliffProbes`, `buildSwiftRecords`, and `packVisibleSwifts`:
   - `prepCliffProbes()` replaces per-cell `BigInt` heap allocations with native `i64` `mix64` arithmetic across the `±8` (`17 x 17 <= 289`) wrap-safe cell window, filters O'Neill Option B glass window strips and `spawnThreshold`, and writes candidate `(cliffS, cliffU, hCell)` probes into linear memory while preserving exact injectable `heightSampler` call order.
   - `buildSwiftRecords()` computes 4-neighbor gradient slope via scaled IEEE `$hypot`, outward cliff normal & tangent, flock/bird `i64` hashes, and Option B clearances, writing up to `MAX_CACHED_SWIFTS = 288` SoA records directly in linear memory.
   - `packVisibleSwifts()` wraps delta `s`, distance-culls `<= 380 m`, partial-selection-sorts top `cap` (`64` / `144`) nearest swifts, computes `nearFade * farFade` distance fade, and packs 12 `f32` elements per instance into `outPacked[144 * 12]`.
2. Added `packages/render/src/canyon-swifts/wasm/build.ts` (`--check` verified against `wat2wasm`), committed compiled `canyon-swifts-kernel.wasm` (**3,123 B** <= 4,096 B), and generated `bytes.ts`.
3. Added `packages/render/src/canyon-swifts/wasm/index.ts` using pure-JS `Int16Array(128)` `B64_LUT` (`0` `atob`/`Buffer`), lazy synchronous `WebAssembly.Module` + 1-page `WebAssembly.Instance`, `activeTag`/`activeGen` multi-scratch tracking, and `setForceCanyonSwiftsTsFallback()` / `resetCanyonSwiftsWasmForTests()`.
4. Added minimal hook in `packages/render/src/canyon-swifts/placement.ts` (`0` edits to `pass.ts`, `*.wgsl`, `index.ts`, or `packages/core`), preserving transparent pure-TS fallback, `scratch.records` population on cold rebuilds, and zero per-frame heap allocations.
5. Added `packages/render/src/canyon-swifts/wasm.test.ts` verifying binary budget/imports/static 1-page memory/`atob`+`Buffer`-free decoding/`--check`, bounds clamping, `WebAssembly === undefined` & throwing-`Module` TS fallback, `0`-ULP `Uint32Array` & `Object.is` record parity across cliff-rich, standard, seam wrap, `NaN`-hole, `low`/`high` tier, and Option B (`bands: 6` & `3`) cases, interleaved scratches, mid-stream TS toggle, and Rule-9 `@arcward/perfkit` `measureBudget`.

## Measurements (verified after final edit)

- `canyon-swifts-kernel.wasm`: **3,123 B** (`<= 4,096 B` cap, `0` WASM imports, static 1 page = `65,536 B`).
- `node packages/render/src/canyon-swifts/wasm/build.ts --check`: PASS (`OK: canyon-swifts-kernel.wasm (3123 B <= 4096 B) and bytes.ts match canyon-swifts-kernel.wat`).
- `pnpm exec biome check` (`5` files): PASS (`0` errors).
- `pnpm --filter @arcward/render run typecheck` (`tsc --noEmit -p tsconfig.json`): PASS (`0` errors).
- `pnpm --filter @arcward/render exec vitest run --project node src/canyon-swifts/`: **2/2 files passed, 12/12 tests passed**:
  - `wasm.test.ts`: `0`-ULP `Uint32Array` + `Object.is` record parity across all 5 suites (`warm` + `cold`), `@arcward/perfkit` `measureBudget`: warm WASM `0.0108 ms` raw (`0.0108 ms` norm) vs TS `0.0247 ms` (**2.29x**, real budget `< 0.15 ms` / Rule-9 CI guard `1.5 ms`); cold rebuild WASM `0.0641 ms` raw (`0.0641 ms` norm) vs TS `0.4402 ms` (**6.87x**, real budget `< 1.5 ms` / Rule-9 CI guard `15.0 ms`).
  - `pass.test.ts`: `cpu.canyon-swifts warm pack: 0.0124 ms` raw (`0.0124 ms` norm, down from `0.0369 ms` TS baseline).
- `pnpm --filter @arcward/render exec vitest run --project node`: **259/259 files passed, 1585/1585 tests passed**.
- `pnpm --filter @arcward/tool-check test`: **10/10 files passed, 68/68 tests passed**.
- `pnpm --filter @arcward/web run build`: PASS (`built in 974ms`).
- `#8544` IP word-boundary grep on new files/changes: `IP_NEW_FILES_CLEAN`.
