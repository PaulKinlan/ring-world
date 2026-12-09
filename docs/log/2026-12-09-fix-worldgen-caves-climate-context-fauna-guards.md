# 2026-12-09: Worldgen caves, climate, context, and fauna defensive guards (Refs #1644)

Tool: `[antigravity opus-5.5-high]` (switched to `hydrogen-l-tf-high` after fauna commit), swarm worker `player-controller`, with two helpers in their own worktrees (`wg-1`: `caves/`; `wg-2`: `climate/` and `context/`). Both helper commits were reviewed, verified across the full package, and cherry-picked onto this branch.
Branch: `antigravity/fix-worldgen-caves-climate-context-fauna-guards`, from `origin/main@1d025206`.

## Scope

15 owned code/test files plus this log:
- `packages/worldgen/src/caves/{types,sdf,entrances,wasm/runtime,caves.test,wasm.test}.ts`
- `packages/worldgen/src/climate/{climate,climate.test,wasm/index,wasm/wasm.test}.ts`
- `packages/worldgen/src/context/{ring-context,ring-context.test}.ts`
- `packages/worldgen/src/fauna/{catalog,place,fauna.test}.ts`

Untouched: all `public.ts`, folder `index.ts` barrels, `packages/worldgen/src/index.ts`, `golden-cases.ts`, `.wat`/`.wasm`, `packages/core`, `pnpm-lock.yaml`, `.github/`.

## Changes (all valid finite paths unchanged)

### `caves/` (from `wg-1`, commit `2846c0a4`)
- `types.ts`: `caveProfileForProvinceId` checks `typeof id === 'string'` and `Object.hasOwn(PROVINCE_CAVE_PROFILES, id)` so inherited prototype keys (`constructor`, `__proto__`, `toString`) cannot leak. `getCaveContext` tolerates non-array `provinceStyles`, holes, missing `data`, and non-finite `tilesAround0` (giving period 1 instead of `NaN`).
- `sdf.ts`: `isValidCaveRingContext` requires `ctx.spec`; `ensureColumnProvince` skips out-of-range style indices; `evalCaveColumnDensitiesInto` checks `outDensity instanceof Float64Array`.
- `entrances.ts`: `sampleEntranceCylinderAt` and `caveEntrancesNear` early-out on nullish context or non-finite coordinates / inverse scales; sinkholes skip out-of-range style indices and reject NaN `sinkBias`, `surfH`, `foundH`, or `slope`; starwells reject non-finite `surfH`/`foundH`; `collectGridEntrances` rejects non-safe-integer cell band bounds (preventing infinite loops on `|u| ~ 1e300`).
- `wasm/runtime.ts`: `caveSampleIntoWasm` and `evalCaveColumnDensitiesWasm` check `h`/`u`/`surfaceH`/`foundationH`/lattice indices (`|v| <= 2^32`, `ix in [0, MAX_SAFE_INTEGER]`) before entering the `.wat` kernel (avoiding non-saturating `i32.trunc_f64_s` / `i64.trunc_f64_u` traps without modifying `.wat`/`.wasm`), falling back cleanly to the bit-identical TS reference; `themeToId` handles unknown themes explicitly; `evalCaveColumnDensitiesWasm` checks `Float64Array`.

### `climate/` & `context/` (from `wg-2`, commit `b6127bf8`)
- `climate/climate.ts`: `ringClimate` throws `RangeError` on cache misses for nullish `ctx`/`spec`, non-finite `waterLevelM`, or non-finite/`<= 0` `builderPeriodS` (zero cost on WeakMap cache hits). Missing `spec.light`/`light.artificial`/`spec.atmosphere` default safely via `?.`; non-finite `provincePeriodS` gives `firstPeriodX = 2`. `climateInto` creates a fresh sample if `out` is nullish/primitive. `marchRow` and `marchAcross` throw `RangeError` on non-typed-array buffers (`DataView`, plain arrays) and `windSign !== 1 && windSign !== -1`.
- `climate/wasm/index.ts`: `tryBuildClimateGridWasm` rejects nullish `ctx`, invalid `windSign`, missing/non-finite `kRow`/`kU`, and `|rowYB| > 2^24` before the kernel hits `i32.trunc_f64_s` (falling back to TS). `trySampleClimateWasm` checks non-null objects, `Float32Array` grids, and `noiseOctaves?.firstPeriodX`.
- `context/ring-context.ts`: `buildProvinceTable` validates finite `>= 0` `drawWeight` and finite `> 0` total; skips missing `paletteOffsets` / non-array RGB entries. `evalBuilderRowTerms`, `evalBuilderRaw`, and `sampleProvinceInto` guard nullish outputs/octaves and `< 9`-slot blend arrays.

### `fauna/` (commit `baad9f55`)
- `catalog.ts`: `generateFaunaCatalog` coerces nullish/non-object `opts` to `{}`.
- `place.ts`: `placeFaunaCell` throws `TypeError` on nullish/non-object `ctx`; returns empty tiles for missing/non-array `catalog` or `catalog.species`; ignores non-array pool id lists; assigns zero weight to nullish species entries; bounds `spIdx <= 0xffff` (`Uint16Array`); safely falls back when `herdSize` is not an array; and validates `EcologyGrid` structure (`layout`, `foodWeb.roleIds`, `foodWeb.slotById instanceof Map`, `0 <= speciesCount <= 65536`) before sizing scratch arrays.

## Determinism & Bit-Identity Verification

- `0` banned `Math.{sin,cos,tan,exp,log,pow,hypot,cbrt,random}`, `**`, or `Date` in any non-test `.ts`; `0` float reorders or clamps biting valid inputs.
- **Fauna:** Pre- vs post-edit FNV hash across `small`, `tuned`, and `bishop` presets (catalog JSON + 40 × 5 cell placements each with and without `EcologyGrid`) matched identically: **`b7eb1478`** before and after guards, plus in-tree parity test in `fauna.test.ts`.
- **Climate & Context:** Pre-hardening pinned FNV digests verified bit-identical (`4e5484dc` for climate WASM+TS, `d01045a5` for context), plus cross-preset SHA-256 sweep (`88b5acfe…`) on `origin/main` vs branch.
- **Caves:** Pre-hardening pinned FNV digest across `small`/`tuned`/`great` columns, entrances, and context profiles verified bit-identical in `caves.test.ts`.
- Existing `golden*.test.ts` and WASM-vs-TS parity tests pass untouched.

## Verification

- `npx biome check packages/worldgen`: `274` files checked, `0` fixes.
- `pnpm --filter @arcward/worldgen exec tsc --noEmit`: PASS.
- `pnpm --filter @arcward/worldgen exec vitest run --project node`: **`63 passed | 1 skipped (64)`** (`src/overview/picture.test.ts` pre-existing skipped), **`383 passed | 1 skipped (384)`** tests PASS.
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`).
- Merge check against latest `origin/main`: clean (`0` conflicts).
- `0` raw `performance.now()` in any test file.
