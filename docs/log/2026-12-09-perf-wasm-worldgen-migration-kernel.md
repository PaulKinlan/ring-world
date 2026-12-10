# 2026-12-09: `@arcward/worldgen` `ecology/migration` WASM kernel (`#9883`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/perf-wasm-worldgen-migration-kernel` (branched from `origin/main` at `41985d60a`)
- **Dispatch (`#9883`):** 3-step `@arcward/worldgen` WASM dispatch (`ecology/food-web.ts`, `ecology/migration.ts`, `caves/entrances.ts`)

## Dispatch Triage

1. **Step 1 — `packages/worldgen/src/ecology/food-web.ts` (Skipped):**
   Inspected all `322` lines of `packages/worldgen/src/ecology/food-web.ts`. It executes once during grid construction over `<= 32` species (`ECOLOGY_MAX_SPECIES`), constructing `Map` lookups and JS record arrays (`Species`, `EcologySpeciesEntry[]`, `FoodWebLink[]`) with no dense numeric vector loop.
2. **Step 2 — `packages/worldgen/src/ecology/migration.ts` (Implemented):**
   Moved both the 5-cell neighbor stencil (`sampleMigrationFlowInto` -> `evalFlowStencilWasm`) and the full-grid corridor scanner (`listActiveMigrationCorridors` -> `scanCorridors` for grids `<= 2,048` cells) into a synchronous zero-import WAT/WASM kernel under `packages/worldgen/src/ecology/migration-wasm/`.
3. **Step 3 — `packages/worldgen/src/caves/entrances.ts` (Skipped):**
   Checked open PRs before touching `caves/`; open PR `#3519` (`antigravity/feat-m3-worldgen-caves-optionb-24gen`) currently edits `packages/worldgen/src/caves/entrances.ts`, so Step 3 was skipped cleanly to preserve PR disjointness.

## Implementation Summary (`migration-wasm`)

- **Files modified / added:**
  - `packages/worldgen/src/ecology/migration.ts`
  - `packages/worldgen/src/ecology/migration-wasm/migration-kernel.wat`
  - `packages/worldgen/src/ecology/migration-wasm/migration-kernel.wasm`
  - `packages/worldgen/src/ecology/migration-wasm/bytes.ts`
  - `packages/worldgen/src/ecology/migration-wasm/build.ts`
  - `packages/worldgen/src/ecology/migration-wasm/runtime.ts`
  - `packages/worldgen/src/ecology/migration-wasm/wasm.test.ts`
  - `docs/log/2026-12-09-perf-wasm-worldgen-migration-kernel.md`
- **WASM module invariants:**
  - Binary size: **`3,720 B`** (`<= 4,096 B` synchronous compilation budget).
  - Imports: **`0`**.
  - Memory: static **`6`-page** (`393,216 B`) fixed linear memory (`0 memory.grow`; `mem.grow(1)` throws `RangeError`).
  - Exports: `mem`, `evalFlowStencil`, `scanCorridors`.
  - Pure-JS `Int16Array(128)` lookup-table base64 decoder (`decodeMigrationWasmB64` in `runtime.ts`), with zero `atob` or `Buffer` usage in runtime code.
  - Linux CI / absent-`wat2wasm` safety: `resolveWat2Wasm(): string | null` and guarded `--check` path in `build.ts` fall back to validating `migration-kernel.wasm` against `WebAssembly.validate` and the `4,096 B` limit when `wat2wasm` is not installed.
- **IEEE-754 parity:**
  - Implemented `detmath.dhypot` Veltkamp splitting (`$dhypot`) directly in WAT and matched TypeScript's exact floating-point evaluation order (`(-uNorm * dsin(seasonAngle)) * 0.12`).
  - `wasm.test.ts` asserts `0`-ULP (`Object.is` / `toEqual`) parity against pure TypeScript across open rings, `presets.great` (`1 AU`), Option B (`bands: 6` land+sea and `bands: 3`), `> 2,048`-cell stencil fallback, `setCellDamage`, and missing `globalThis.WebAssembly` fallback.

## Measurements & Verification

All runs below were captured after the final code edit:

- `node packages/worldgen/src/ecology/migration-wasm/build.ts` & `--check` (default `PATH` and stripped `PATH` without `wat2wasm`): `3,720 B <= 4,096 B`, byte-identical to `.wat`, exit `0`.
- `biome check` on `packages/worldgen/src/ecology`: `Checked 18 files`, `0` issues.
- `tsc -p packages/worldgen/tsconfig.json --noEmit`: exit `0`.
- Targeted `vitest run --project node src/ecology/migration.test.ts src/ecology/migration-wasm/wasm.test.ts`: `2/2` files, `8/8` tests passed (`1.01s`).
  - `measureBudget`: `sample: WASM=1.306us vs TS=9.219us (7.06x); scan(512): WASM=0.3798ms vs TS=4.2228ms (11.12x)`.
  - `migration.test.ts`: `cpu.ecology.sampleMigrationFlowInto: 0.0316 ms raw (0.0316 ms norm, factor=1.00)`.
- Stripped-`PATH` (without `wat2wasm`) targeted `vitest run --project node`: `2/2` files, `8/8` tests passed (`1.11s`), `sample: WASM=1.401us vs TS=9.412us (6.72x); scan(512): WASM=0.3890ms vs TS=3.8710ms (9.95x)`.
- Full `@arcward/worldgen` node suite (`vitest run --project node`): `106` test files passed, `1` skipped (`src/overview/picture.test.ts`, pre-existing skip), `576` tests passed, `1` skipped (`577` total, `16.18s`).
- `node tools/check/src/cli.ts`: all `17` repo checks passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene, pr-quality-guards`).
- `@arcward/web` production Vite build: `built in 1.18s`.
