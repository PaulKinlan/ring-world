# Session log: modularize `packages/sim/src/fauna/state.ts` (#6970)

- **Date:** 2026-12-16
- **Issue:** #6970 (Refs #5374)
- **Branch:** `antigravity/sim-fauna-state-split-6970`

## Summary

Split `packages/sim/src/fauna/state.ts` (`1,505` LOC — largest remaining god-file in `packages/sim` after `#6966`) into 6 strictly acyclic modules all `<= 436` LOC (`<= 600` LOC ceiling), preserving all 17 exports (`17` constants/functions, including 4 re-exports) and bit-for-bit `@arcward/detmath` / WASM determinism identically:

| File | LOC | Responsibility |
| --- | --- | --- |
| `packages/sim/src/fauna/state-runtime.ts` | `308` | `FaunaRuntime` WeakMap store, scratch positions, lifecycle reset, seasonal phase, and 3x3 cell window helpers |
| `packages/sim/src/fauna/state-env.ts` | `209` | Ring-seed caches, ecology species slot mapping, deterministic seed angles, and climate/weather sync |
| `packages/sim/src/fauna/state-queries.ts` | `336` | Public enablement, snapshot, provider setters, `triggerFaunaScatter` / `triggerFaunaCall`, and `queryNearbyFauna` |
| `packages/sim/src/fauna/state-steer.ts` | `436` | Herd steering (`steerResidentHerdsSeasonalAndBeckon` WASM fast path + 0-ULP TS reference) and test helpers |
| `packages/sim/src/fauna/state-step.ts` | `271` | Fixed-tick `stepFauna` simulation entrypoint and `exportCatalogSummary` telemetry helper |
| `packages/sim/src/fauna/state.ts` | `24` | Thin facade re-exporting all 17 public symbols (`17` constants/functions) |

Graduated `packages/sim/src/fauna/state.ts` (`1,505` LOC cap) completely out of `tools/check/src/ratchets/god-files-allowlist.json`.

## Checks & Budgets

- Targeted `@arcward/sim` fauna suite (`vitest run --project node src/fauna/`): `7 passed (7)` files, `48 passed (48)` tests (`stepFauna(great+ecology): wasm=0.0166 ms/tick vs ts=0.0236 ms/tick (1.42x)` vs `0.40 ms` budget; `creatures=118 tick=0.1557 ms`; `stepCreatures(192): wasm=0.0271 ms/tick vs ts=0.0445 ms/tick`).
- `node tools/check/src/cli.ts`: `24/24` repo checks passed.
- Stage-1 off-GPU check (`env -u CI pnpm check --strict --browser=none` on `4461cefc2`): passed in `81 s` (`Tasks: 14 successful, 14 total`; `@arcward/sim:test:node` `122 passed | 1 skipped (123)` / `949 passed | 1 skipped (950)`; `@arcward/web:test:node` `484/484` / `2943/2943`; `bundle-budget: passed`).
- Stage-2 full `pnpm check` (including browser tests) executed on the `origin/main`-merged PR head (recorded in PR #6971 comment).
