# 2026-12-09 — `chore(tooling)`: Opt `packages/{ui,audio,sim,worldgen}` into `#1495` `gen-exports` `public.ts` Discovery (`#2049`)

- **Agent:** `[antigravity gemini-flash-next]` (`@render-trees`)
- **Branch:** `antigravity/chore-2049-gen-exports-opt-in`
- **Issue:** `#2049`

## Summary

Opted `packages/ui`, `packages/audio`, `packages/sim`, and `packages/worldgen` cleanly into `#1495` `gen-exports` (`tools/check/src/exports-cli.ts --write --mode public`), eliminating manual `src/index.ts` barrel contention while preserving **100%** symbol-for-symbol public API parity (every exported value and type identifier preserved identically, zero additions or removals). Left root `package.json`, `packages/core`, `packages/render`, `.github/workflows/**`, and `pnpm-lock.yaml` untouched.

## Changes

- **`packages/ui` (`23` `public.ts` files + `@generated` `src/index.ts`):**
  - Added `src/core/public.ts` (`../mount.ts`, `../scrim.ts`, `../types.ts`) plus `src/panels/<panel>/public.ts` across all `22` exported panel submodules (`430/430` exported value/type entries matched: `0` missing, `0` extra).
- **`packages/audio` (`14` `public.ts` files + `@generated` `src/index.ts`):**
  - Added `src/core/public.ts` (`../start.ts`, `../wind-params.ts`) plus `<feature>/public.ts` across all `13` audio submodules (`334/334` exported value/type entries matched: `0` missing, `0` extra).
- **`packages/sim` (`26` `public.ts` files + `@generated` `src/index.ts`):**
  - Added `src/core/public.ts` (`./*.ts` + `../worker.ts`), `src/craft/chord/public.ts`, plus `<feature>/public.ts` across all `23` remaining sim submodules (`807/807` exported value/type entries matched: `0` missing, `0` extra).
- **`packages/worldgen` (`20` `public.ts` files + `@generated` `src/index.ts`):**
  - Added `src/worker/public.ts` (`../worker.ts`), `src/life/{placement,shapes,tree-of-life}/public.ts`, `src/overview/{public,plants/public}.ts`, `src/water/{public,network/public}.ts`, `src/volume/public.ts` (`export * from './index.ts'`), plus all `11` remaining feature `public.ts` entrypoints (`237/237` exported entries matched: `0` missing, `0` extra).

## Verification

- `node tools/check/src/exports-cli.ts`: PASS — `Checked 18 package barrel(s) (4 opted into @generated public.ts discovery).`
- `node tools/check/src/cli.ts`: PASS — `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`
- `pnpm turbo run typecheck lint --affected`: PASS (`10/10` — `@arcward/audio`, `@arcward/sim`, `@arcward/ui`, `@arcward/worldgen`, `@arcward/web`)
- `pnpm --filter @arcward/tool-check test`: PASS (`5/5` files, `37/37` tests)
- `pnpm --filter @arcward/ui exec vitest run --project node`: PASS (`38/38` files, `144/144` tests)
- `pnpm --filter @arcward/audio exec vitest run --project node`: PASS (`26/26` files, `165/165` tests)
- `pnpm --filter @arcward/sim exec vitest run --project node`: `43 passed | 1 skipped (44)` files, `367 passed | 1 skipped (368)` tests
- `pnpm --filter @arcward/worldgen exec vitest run --project node`: `63 passed | 1 skipped (64)` files, `340 passed | 1 skipped (341)` tests
- `pnpm --filter @arcward/web exec vitest run --project node`: PASS (`111/111` files, `499/499` tests, `7.60s`)
- `pnpm --filter @arcward/web build`: PASS (`1.63s`)
