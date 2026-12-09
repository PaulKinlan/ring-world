# #2047 CI Speedup Batch 6: `@arcward/render` & Remaining `@arcward/worldgen` Node Tests

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`)
- **Date:** 2026-12-09
- **Refs:** `#2047`
- **Branch:** `antigravity/perf-2047-render-and-worldgen-node-tests`

## Scope

Eliminated redundant default-`50 ms` `measureBudget` per-round sleeps across 12 disjoint Node test files in `@arcward/render` (7 files) and `@arcward/worldgen` (5 files) with zero open-PR overlaps (`0` `*.browser.test.ts`, `0` weakened assertions, `0` raw `performance.now()`, `0` non-test `src/` edits).

## Changes

- `packages/render/src/ecology/pass.test.ts`: tightened `{ rounds: 20, warmups: 5 }` -> `{ rounds: 8, warmups: 2, pauseMs: 5 }`.
- `packages/render/src/world-markings/wasm.test.ts`: passed `{ rounds: 5, warmups: 1, pauseMs: 5 }` to `measureBudget`.
- `packages/render/src/inscriptions/inscriptions.test.ts`: passed `{ rounds: 5, warmups: 1, pauseMs: 5 }` to `measureBudget`.
- `packages/render/src/digging/surface-nets.test.ts`: passed `{ rounds: 5, warmups: 1, pauseMs: 5 }` to `measureBudget`.
- `packages/render/src/water/wasm.test.ts`: passed `{ rounds: 5, warmups: 1, pauseMs: 5 }` to both `packWaterTileData` and `createWaterRippleTexture` `measureBudget` calls.
- `packages/render/src/shadows/cascades.test.ts`: passed `{ rounds: 5, warmups: 1, pauseMs: 5 }` to `measureBudget`.
- `packages/render/src/terrain/cache-wasm.test.ts`: added `pauseMs: 5` (`{ warmups: 2, rounds: 3, pauseMs: 5 }`).
- `packages/worldgen/src/fauna/fauna.test.ts`: tightened `{ warmups: 3, rounds: 10 }` / `{ warmups: 3, rounds: 12 }` -> `{ warmups: 2, rounds: 6, pauseMs: 5 }` / `{ warmups: 2, rounds: 8, pauseMs: 5 }`.
- `packages/worldgen/src/life/tree-of-life/tree-of-life.test.ts`: added `pauseMs: 5` (`{ rounds: 5, warmups: 1, pauseMs: 5 }`).
- `packages/worldgen/src/overview/plants/plants.test.ts`: added `pauseMs: 5` (`{ rounds: 5, warmups: 1, pauseMs: 5 }`).
- `packages/worldgen/src/overview/preview/wasm/wasm.test.ts`: added `pauseMs: 5` to all 4 `measureBudget` calls (`{ rounds: 4, warmups: 1, pauseMs: 5 }`).
- `packages/worldgen/src/ecology/ecology.test.ts`: added `pauseMs: 5` (`{ rounds: 5, warmups: 1, pauseMs: 5 }`).

## Measured `CI=1` Timings (`node --maxWorkers=1`)

| File | Tests | Baseline (`CI=1`) | After (`CI=1`) | Delta |
| --- | ---: | ---: | ---: | ---: |
| `packages/render/src/ecology/pass.test.ts` | 5 | 1,050 ms | **77 ms** | **`-92.7%`** |
| `packages/render/src/world-markings/wasm.test.ts` | 5 | 278 ms | **86 ms** | **`-69.1%`** |
| `packages/render/src/inscriptions/inscriptions.test.ts` | 8 | 277 ms | **94 ms** | **`-66.1%`** |
| `packages/render/src/digging/surface-nets.test.ts` | 15 | 385 ms | **189 ms** | **`-50.9%`** |
| `packages/render/src/water/wasm.test.ts` | 4 | 1,965 ms | **1,165 ms** | **`-40.7%`** |
| `packages/render/src/shadows/cascades.test.ts` | 21 | 543 ms | **348 ms** | **`-35.9%`** |
| `packages/render/src/terrain/cache-wasm.test.ts` | 4 | 894 ms | **801 ms** | **`-10.4%`** |
| `packages/worldgen/src/fauna/fauna.test.ts` | 7 | 1,603 ms | **624 ms** | **`-61.1%`** |
| `packages/worldgen/src/life/tree-of-life/tree-of-life.test.ts` | 12 | 346 ms | **144 ms** | **`-58.4%`** |
| `packages/worldgen/src/overview/plants/plants.test.ts` | 8 | 396 ms | **198 ms** | **`-50.0%`** |
| `packages/worldgen/src/overview/preview/wasm/wasm.test.ts` | 4 | 1,946 ms | **1,388 ms** | **`-28.7%`** |
| `packages/worldgen/src/ecology/ecology.test.ts` | 13 | 879 ms | **689 ms** | **`-21.6%`** |
| **Total (`12` targeted files)** | **106** | **10,562 ms** | **5,803 ms** | **`-45.1%`** |

## Verification

- `CI=1 pnpm --filter @arcward/render exec vitest run --project node --maxWorkers=1` (`7` targeted files): `7/7 (62/62)` PASS (`Duration 4.05 s`).
- `CI=1 pnpm --filter @arcward/worldgen exec vitest run --project node --maxWorkers=1` (`5` targeted files): `5/5 (44/44)` PASS (`Duration 3.88 s`).
- `npx biome check` (`12/12` files), `tsc --noEmit` (`@arcward/render`, `@arcward/worldgen`), `node tools/check/src/cli.ts`: PASS.
