# Log: modularize `packages/worldgen/src/life/placement/wasm/pass2-batch/runtime.ts` (`#7067`)

- **Issue:** `#7067` (`Refs #5374`)
- **Scope:** Split `packages/worldgen/src/life/placement/wasm/pass2-batch/runtime.ts` (`1,080` LOC) into cohesive, strictly acyclic `<= 600` LOC submodules under `packages/worldgen/src/life/placement/wasm/pass2-batch/`, remove `"packages/worldgen/src/life/placement/wasm/pass2-batch/runtime.ts"` from `tools/check/src/ratchets/god-files-allowlist.json` (`-1,080` allowlist cap LOC), and lock exports/LOC/DAG/no-`performance.now()` with `runtime-barrel.test.ts`.

## Design & Module Split

1. `packages/worldgen/src/life/placement/wasm/pass2-batch/runtime-kernel.ts` (`205` LOC)
   - `instantiatePass2BatchKernel` (linear-memory typed-array view construction and sin/cos gradient table init) and `ensureRingConfig` (per-ring constants and compiled species table upload).
2. `packages/worldgen/src/life/placement/wasm/pass2-batch/runtime-gully.ts` (`315` LOC)
   - `writeGullyBlock`, `appendGullyCell`, `writeRiverSeg`, `relSShift`, `tileHasAnyLakeNear`, `trySetupMode5River`, and `setupGullyTile` (modes `0..5`).
3. `packages/worldgen/src/life/placement/wasm/pass2-batch/runtime-noise.ts` (`207` LOC)
   - `evalNoiseAndCombineStage` (V1 `single`/`dual` vs V2 noise dispatch, terrace delta evaluation, and mode `0..5` carving dispatch).
4. `packages/worldgen/src/life/placement/wasm/pass2-batch/runtime.ts` (`382` LOC)
   - Retains `PASS2_BATCH_CHUNK_CAP`, `PASS2_BATCH_MAX_SPECIES`, `PASS2_BATCH_MAX_SITES`, `Pass2BatchKernel` type re-export, `canUsePass2BatchV2` re-export, `disposePass2BatchWasmInstances`, `getPass2BatchModules` (preserving the `try { ... new WebAssembly.Module ... } catch` SIMD fallback guard verified by `wasm-simd-fallback.test.ts`), `setPass2BatchWasmDisabledForTest`, `getPass2BatchKernel`, `Pass2BatchInput`, and `runPass2BatchWasm`.
5. `packages/worldgen/src/life/placement/wasm/pass2-batch/runtime-barrel.test.ts` (`66` LOC)
   - Locks exact runtime export parity (`8/8` exports), `<= 600` LOC per module, zero `performance.now()`, and strictly acyclic local imports.
6. `apps/web/dev/rolldown-chunks.ts`
   - Verified `WORLDGEN_SHARED_GROUP` already covers `packages/worldgen/src/` excluding `generators/*-v*.ts`, and `dev/worklet-dist.test.ts` passed (`bootClosure=54`) with zero bundler rule changes needed.

## Verification & Measurements

- Line counts (`wc -l`):
  - `runtime.ts`: `382` LOC
  - `runtime-kernel.ts`: `205` LOC
  - `runtime-gully.ts`: `315` LOC
  - `runtime-noise.ts`: `207` LOC
  - `runtime-barrel.test.ts`: `66` LOC
- `pnpm exec biome check --write`: passed (`11` files checked).
- `pnpm --filter @arcward/worldgen typecheck`: passed.
- `env -u CI pnpm --filter @arcward/worldgen exec vitest run --project node src/life/placement/`: `9` files / `49` tests passed in `3.19s` (`wasm.test.ts` 0-ULP V1/V2 fallback parity passed; 5-preset forests best `0.914 ms/tile`, `0.893 ms` norm; V2 dense forests best `1.027 ms/tile`, `1.009 ms` norm vs `2 ms` budget; `runtime-barrel.test.ts` `3/3` passed).
- `env -u CI pnpm --filter @arcward/web exec vitest run dev/worklet-dist.test.ts`: passed (`1/1` in `2.41s`, `bootClosure=54`).
- `env -u CI pnpm --filter @arcward/tool-check exec vitest run src/wasm-simd-fallback.test.ts`: passed (`2/2` in `385ms`).
- `node tools/check/src/cli.ts --skip-bundle-budget`: all repo checks passed.
- **Stage-1 (`60ccae4d6`):** `env -u CI pnpm check --strict --browser=none` passed (`pnpm check passed on 60ccae4d6 in 109 s`, `repo checks`, `20/20` affected tasks, `@arcward/worldgen:test:node` `187 passed | 1 skipped (188)` / `1079 passed | 1 skipped (1080)`, `bundle-budget` passed).
- **Stage-2 (`121fa3269` after merging `origin/main@ae0955f77`):** full `env -u CI pnpm check` passed (`pnpm check passed on 121fa3269 in 112 s`), including `@arcward/worldgen:test:browser` `23/23` files / `34/34` tests in `3.28s` (`browser tests (full: @arcward/worldgen): passed in 4.2 s`), `repo checks` `24/24`, and post-build `bundle-budget`.
