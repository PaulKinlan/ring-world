# `#2047` Batch 9: `apps/collector`, `@arcward/sim`, `@arcward/worldgen`, & Tools Node Test Speedups

- **Date:** 2026-12-09
- **Author:** `[antigravity hydrogen-l-tf-high]` (`render-trees`)
- **Branch:** `antigravity/perf-2047-tools-collector-and-remaining-tests`
- **Issue:** Refs `#2047`
- **Goal:** Eliminate redundant `measureBudget` `pauseMs: 50` sleeps and repeated fixture scans across untouched Node test suites in `apps/collector`, `packages/sim/src/{ecology,fauna,inventory,lore,world-markings}`, and `packages/worldgen/src/{context,lore,models}` (while skipping suites that are already `< 500 ms` or exercise intentional real timings/trace recordings).

## What Changed

1. **`apps/collector` (2 files):**
   - `apps/collector/src/og/render-png.test.ts`: passed `{ rounds: 3, warmups: 1, pauseMs: 5 }` to `measureBudget(...)`.
   - `apps/collector/src/sourcemaps/sourcemaps.test.ts`: passed `{ rounds: 5, warmups: 1, pauseMs: 5 }` to `measureBudget(...)`.
2. **`packages/sim` (`ecology/`, `fauna/`, `inventory/`, 5 files):**
   - `packages/sim/src/fauna/fauna.test.ts`: lowered `{ warmups: 10, rounds: 100 }` (`110 * 50 ms = 5,500 ms` sleep) to `{ warmups: 2, rounds: 10, pauseMs: 5 }` and `{ warmups: 5, rounds: 30 }` (`35 * 50 ms = 1,750 ms` sleep) to `{ warmups: 1, rounds: 5, pauseMs: 5 }`.
   - `packages/sim/src/ecology/wasm/wasm.test.ts`: updated all 6 `measureBudget` calls from `{ rounds: 6, warmups: 2 }` (`2,400 ms` sleep) to `{ rounds: 5, warmups: 1, pauseMs: 5 }` (`180 ms` sleep).
   - `packages/sim/src/ecology/ecology.test.ts`: added `pauseMs: 5` to `{ rounds: 3, warmups: 1, pauseMs: 5 }`.
   - `packages/sim/src/fauna/wasm/wasm.test.ts`: updated both `measureBudget` calls from `{ rounds: 6, warmups: 2, pauseMs: 10 }` to `{ rounds: 5, warmups: 1, pauseMs: 5 }`.
   - `packages/sim/src/inventory/inventory.test.ts`: lowered `{ rounds: 5, warmups: 1, pauseMs: 10 }` to `{ rounds: 5, warmups: 1, pauseMs: 5 }`.
3. **`packages/worldgen` (`context/`, `lore/`, `models/`, 3 files):**
   - `packages/worldgen/src/models/sites.test.ts`: memoized `populatedCells(ctx, want)` per `RingContext` so 6 test blocks reuse the initial populated-cell discovery list without rescanning empty level-5 cells on every test while running identical assertions.
   - `packages/worldgen/src/lore/lore.test.ts`: passed `{ rounds: 5, warmups: 1, pauseMs: 5 }` to both `measureBudget(...)` calls.
   - `packages/worldgen/src/lore/wasm/wasm.test.ts`: lowered `{ rounds: 4, warmups: 1, pauseMs: 10 }` to `{ rounds: 4, warmups: 1, pauseMs: 5 }`.

## Scanned & Untouched (Already Fast or Intentional Real Timings)

- `tools/check`: `7/7` files (`47/47` tests) PASS in `621 ms` (max test `391 ms` WGSL repo scan).
- `tools/logs`: `7/7` files (`63/63` tests) PASS in `279 ms` (max file `71 ms`).
- `tools/trace`: `4/4` files (`28/28` tests) PASS in `12.01 s` (`presets`, `index`, `args` are `2–8 ms`; `record.test.ts` launches real headless Chromium for full GPU trace capture).
- `packages/testkit`: `4/4` files (`28/28` tests) PASS in `2.24 s` (`provider.test.ts` `223 ms` and `browser-slots.test.ts` `476 ms` verify real slot/timeout concurrency with `15–40 ms` timers).
- `apps/collector/src/{worker,admin-worker,worker-prod}.test.ts`: end-to-end Miniflare/SQLite worker tests.

## Measured `CI=1 --maxWorkers=1` Before vs After

### `packages/sim` Targeted Modules (`--project node`, `5/5` files, `36/36` tests PASS)

| Target | Before (`CI=1`) | After (`CI=1`) | Delta |
| --- | ---: | ---: | ---: |
| `src/fauna/fauna.test.ts` | `8,190 ms` | `501 ms` | `-93.9%` (`-7,689 ms`) |
| `src/ecology/ecology.test.ts` | `4,153 ms` | `2,392 ms` | `-42.4%` (`-1,761 ms`) |
| `src/ecology/wasm/wasm.test.ts` | `2,147 ms` | `461 ms` | `-78.5%` (`-1,686 ms`) |
| `src/fauna/wasm/wasm.test.ts` | `1,118 ms` | `312 ms` | `-72.1%` (`-806 ms`) |
| `src/inventory/inventory.test.ts` | `227 ms` | `50 ms` | `-78.0%` (`-177 ms`) |
| **5-File Subtotal** | **`15,835 ms`** | **`3,716 ms`** | **`-76.5%`** (`-12.12 s`) |
| **Total Suite Duration** | **`30.77 s`** | **`5.30 s`** | **`-82.8%`** (`-25.47 s`) |

### `packages/worldgen` Targeted Modules (`--project node`, `5/5` files, `28/28` tests PASS)

| Target | Before (`CI=1`) | After (`CI=1`) | Delta |
| --- | ---: | ---: | ---: |
| `src/models/sites.test.ts` | `7,216 ms` | `3,789 ms` | `-47.5%` (`-3,427 ms`) |
| `src/lore/lore.test.ts` | `484 ms` | `108 ms` | `-77.7%` (`-376 ms`) |
| `src/lore/wasm/wasm.test.ts` | `203 ms` | `319 ms` | `+116 ms` (JIT variance) |
| **Edited Files Subtotal (3 files)** | **`7,903 ms`** | **`4,216 ms`** | **`-46.7%`** (`-3,687 ms`) |
| **5-File Suite Duration** | **`9.87 s`** | **`5.17 s`** | **`-47.6%`** (`-4.70 s`) |

### `apps/collector` (`15/15` files, `164/164` tests PASS)

| Target | Before (`CI=1`) | After (`CI=1`) | Delta |
| --- | ---: | ---: | ---: |
| `src/og/render-png.test.ts` | `364 ms` | `234 ms` | `-35.7%` (`-130 ms`) |
| `src/sourcemaps/sourcemaps.test.ts` | `261 ms` | `78 ms` | `-70.1%` (`-183 ms`) |
| **Package Duration (15 files)** | **`18.68 s`** | **`10.37 s`** | **`-44.5%`** (`-8.31 s`) |

Across all 10 edited test files, per-file execution time dropped from **`24,363 ms` to `8,244 ms`** (**`-66.2%` / `-16.12 s`**).

## Verification

- `CI=1 pnpm --filter @arcward/sim exec vitest run --project node --maxWorkers=1 src/ecology/ src/fauna/ src/inventory/ src/lore/ src/world-markings/`: `5/5` (`36/36`) PASS (`5.30s`).
- `CI=1 pnpm --filter @arcward/worldgen exec vitest run --project node --maxWorkers=1 src/context/ src/lore/ src/models/`: `5/5` (`28/28`) PASS (`5.17s`).
- `CI=1 pnpm --filter @arcward/collector exec vitest run --maxWorkers=1`: `15/15` (`164/164`) PASS (`10.37s`).
- `git diff --name-only | xargs npx biome check`: clean.
- `pnpm --filter @arcward/collector exec tsc --noEmit -p tsconfig.json`, `pnpm --filter @arcward/sim exec tsc --noEmit -p tsconfig.json`, `pnpm --filter @arcward/worldgen exec tsc --noEmit -p tsconfig.json`: `0` errors.
- `node tools/check/src/cli.ts`: PASS.
- `! git diff | grep -q 'performance\.now'`: PASS (`0` occurrences).
