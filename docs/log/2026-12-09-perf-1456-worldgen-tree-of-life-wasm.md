# 2026-12-09: `perf-1456-worldgen-tree-of-life-wasm` (Tree-of-Life WAT/WASM Kernels)

- **Agent:** `[antigravity gemini-flash-next]` (`render-terrain`)
- **Issue:** `#1456` (`enhancement,size-S`, Wave-25 assignment from `#3735`)
- **PR:** `#1462` (`Closes #1456`)
- **Branch:** `antigravity/perf-1456-worldgen-tree-of-life-wasm`
- **Owns:** `packages/worldgen/src/life/tree-of-life/**`, `docs/log/2026-12-09-perf-1456-worldgen-tree-of-life-wasm.md` (`0` edits to `packages/core`, `pnpm-lock.yaml`, `package.json`, `packages/worldgen/src/index.ts`, or `golden/**`)

## Summary

Replaced the BigInt-heavy `deriveSeed` / `Pcg32` and per-call FNV/recursive derivation paths across `@arcward/worldgen`'s `src/life/tree-of-life/` with three synchronous hand-written WAT/WASM modules (`<= 4,096` bytes each, zero external imports), preserving full `workerd`-safe pure-TS fallbacks and exact bit-for-bit output parity:

1. [`lineage-kernel.wat`](../../packages/worldgen/src/life/tree-of-life/wasm/lineage-kernel.wat) -> `lineage-kernel.wasm` (**`4,091 B <= 4,096 B`**):
   - Iterative topological evaluation (`evalLineagesPass1`) eliminates recursive `deriveLineage` recomputations, BigInt `mix64`/`deriveSeed`, and BigInt-backed JS `Pcg32` seeding.
   - Emits rotation angles into `0x2400` for one batched `@arcward/detmath` `dcosBatch`/`dsinBatch` sweep, then runs `evalLineagesPass2` with intermediate `[0.02, 0.96]` clamping matching `jitterRgb(rotateLinearHue(...))` bit-for-bit.
   - Retains compiled binary lineage records in `mem[0x0400..]` for zero-marshal `Uint8Array.set` copy into `species-kernel.wasm`.
2. [`species-kernel.wat`](../../packages/worldgen/src/life/tree-of-life/wasm/species-kernel.wat) -> `species-kernel.wasm` (**`3,626 B <= 4,096 B`**):
   - Batched species derivation (`evalSpeciesBatch`) computing all base and province-specialist `Species` + `PlantSpecies` (`TreeSpecies` / `GroundcoverSpecies`) numeric fields, seeds, `nameSeed`, ecological roles, rooting material masks, and shapes in WASM linear memory, plus hoisted `DEFAULT_PROVINCE_STYLE_IDS` in `species.ts`.
3. [`assemblage-kernel.wat`](../../packages/worldgen/src/life/tree-of-life/wasm/assemblage-kernel.wat) -> `assemblage-kernel.wasm` (**`685 B <= 4,096 B`**):
   - Native 64-bit `fnv1a64` + `mix64` element-key hashing (`elemKeyStr`), `deriveAssemblageSeed`, and `evalAssemblageFits`, paired with `@arcward/detmath` `dpowBatch` via `computeAssemblageAbundances` inside `assemblage.ts`.

## Measurements (`measureBudget`, Node, `runnerFactor = 1.00`)

- **Isolated baseline (`orbital` ring, `16` lineages, `44` species, `6` province styles) -> WASM:**
  - `generateTreeOfLife` isolated (`src/life/tree-of-life/`): `TS = 0.1945 ms -> WASM = 0.0421 ms` (**`4.62×` faster**); `tree-of-life.test.ts` budget check: `0.2021 ms -> 0.0495 ms` (`4.08×` faster; `2.0 ms` real budget).
  - `provinceAssemblage` (`6` styles) isolated: `TS = 0.1741 ms -> WASM = 0.0341 ms` (**`5.11×` faster**).
- **Under full `@arcward/worldgen` Node suite:**
  - `generateTreeOfLife`: `TS = 0.3542 ms -> WASM = 0.0440 ms` (**`8.04×` faster**, `factor = 1.00`).
  - `provinceAssemblage` (`6` styles): `TS = 0.2108 ms -> WASM = 0.0341 ms` (**`6.18×` faster**, `factor = 1.00`).
- **Golden fingerprints (`tree-of-life.test.ts`):** unchanged exact hashes `{"small-familiar":"256bba90","orbital-lowg":"5c2d06f6","great-failing-alien":"ff575ca4"}`.

## Checks Passed

- `node packages/worldgen/src/life/tree-of-life/wasm/build.ts --check`: `lineage-kernel.wasm` (`4,091 B`), `species-kernel.wasm` (`3,626 B`), `assemblage-kernel.wasm` (`685 B`), `bytes.ts` synced.
- `pnpm exec biome check packages/worldgen/src/life/tree-of-life docs/log/2026-12-09-perf-1456-worldgen-tree-of-life-wasm.md`: `10` files, `0` errors/warnings.
- `node tools/check/src/cli.ts`: PASS (`0` raw `performance.now()` hits in `*.test.ts`).
- `pnpm --filter @arcward/worldgen exec vitest run --project node`: `48/49` files passed (`270/271` tests, `1` pre-existing skipped in `src/overview/picture.test.ts`), `16/16` in `src/life/tree-of-life/` (covering TS-vs-WASM bit-for-bit parity across 5 ring configurations, reverse-order `deriveLineage`, `variantIndex >= 2`, Unicode style IDs, non-finite inputs, `workerd` fallback disable toggle, and `> 64` styles).
- `pnpm turbo run typecheck lint --affected`: `6/6` successful.
- `pnpm --filter @arcward/web build`: PASS (`623 ms`).
