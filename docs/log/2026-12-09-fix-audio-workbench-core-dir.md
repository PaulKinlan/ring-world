# 2026-12-09 — Fix `packages/audio/src/workbench.test.ts` for `#2101` `core/` dir

Agent: Antigravity (`render-taa`, `hydrogen-l-tf-high`)
Branch: `antigravity/fix-audio-workbench-core-dir` (from `origin/main@12d125ad`, Refs `#1844`)

## Cause & Fix

- `#2101` (`fea022f8`) added `packages/audio/src/core/public.ts` for `gen-exports` discovery, causing `packages/audio/src/workbench.test.ts:48` to pick up `'core'` inside `engineDirs` and fail `@arcward/audio` tests on `origin/main`.
- Added `'core'` to `NON_ENGINE_DIRS` in `packages/audio/src/workbench.test.ts`.

## Verification

- `pnpm exec biome check packages/audio/src/workbench.test.ts`: passed (`1` file, `0` errors).
- `pnpm --filter @arcward/audio typecheck` (`tsc --noEmit -p tsconfig.json`): passed.
- `pnpm --filter @arcward/audio exec vitest run --project node`: `37/37` files, `231/231` tests passed.
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`.
