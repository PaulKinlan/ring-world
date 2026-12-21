# Log: modularize `packages/worldgen/src/context/ring-context.ts` (`#7122`)

- **Issue:** `#7122` (`Refs #5374`)
- **Scope:** Split `packages/worldgen/src/context/ring-context.ts` (`866` LOC) into clean, strictly acyclic `<= 600` LOC submodules under `packages/worldgen/src/context/`, remove `"packages/worldgen/src/context/ring-context.ts"` from `tools/check/src/ratchets/god-files-allowlist.json` (`-866` allowlist cap LOC), and lock exports/LOC/DAG/no-`performance.now()` with `ring-context-barrel.test.ts`.

## Design & Module Split

1. `packages/worldgen/src/context/ring-context-types.ts` (`141` LOC)
   - Constants (`SEA_LEVEL_M`, `BUILDER_HEIGHT_SCALE_M`, `LOCAL_CELL0_M`, `LOCAL_TILES_PER_CELL0`, `TERRAIN_OCTAVES`, `LOCAL_GAIN`, `PROVINCE_U_CELLS`, `PROVINCE_BLEND_WIDTH`, `TERRACE_STRENGTH`), `MaterialIds`, `ProvinceStyleEntry`, `ProvinceBlend`, `createProvinceBlend`, `RingContext`, and `isPlainRecord`.
2. `packages/worldgen/src/context/ring-context-builder.ts` (`431` LOC)
   - `evalBuilderRowTerms`, `evalBuilderRaw`, `calibrateSeaOffset`, `resolveMaterialIds`, `buildProvinceTable`, `provincePeriodSOf`, and `ringContext`.
3. `packages/worldgen/src/context/ring-context-province.ts` (`317` LOC)
   - `sampleProvinceInto`, `sampleProvinceBatch`, and `provinceBlendAt` with module-level zero-alloc scratch arrays.
4. `packages/worldgen/src/context/ring-context.ts` (`32` LOC)
   - Pure facade preserving all `17` runtime exports and `4` TypeScript interfaces with zero runtime overhead.
5. `packages/worldgen/src/context/ring-context-barrel.test.ts` (`80` LOC)
   - Locks exact runtime export parity (`17/17`), `<= 600` LOC per module, zero `performance.now()`, and strictly acyclic local imports.
6. `apps/web/dev/rolldown-chunks.ts`
   - Verified `MAIN_BOOT_WORLDGEN_GROUP` and `WORKER_WORLDGEN_CORE_SHARED_GROUP` match `packages/worldgen/src/context/` by folder prefix; `dev/worklet-dist.test.ts` passed (`bootClosure=54`) with zero bundler rule changes needed.

## Verification & Measurements

- Line counts (`wc -l`):
  - `ring-context.ts`: `32` LOC
  - `ring-context-types.ts`: `141` LOC
  - `ring-context-builder.ts`: `431` LOC
  - `ring-context-province.ts`: `317` LOC
  - `ring-context-barrel.test.ts`: `80` LOC
- `pnpm exec biome check --write`: passed (`19` files checked).
- `pnpm --filter @arcward/worldgen typecheck`: passed.
- `env -u CI pnpm --filter @arcward/worldgen exec vitest run --project node src/context/`: `7` files / `23` tests passed in `2.36s` (`ring-context.test.ts` `5/5`, `wasm.test.ts` `5/5`, `seed-lineage.test.ts` `3/3`, `seed-lineage-golden.test.ts` `2/2`, `ring-switch-retention.test.ts` `1/1`, `province-mutations.test.ts` `4/4`, `ring-context-barrel.test.ts` `3/3`).
- `env -u CI pnpm --filter @arcward/web exec vitest run dev/worklet-dist.test.ts`: passed (`1/1` in `2.47s`, `bootClosure=54`).
- `node tools/check/src/cli.ts --skip-bundle-budget`: all repo checks passed.
