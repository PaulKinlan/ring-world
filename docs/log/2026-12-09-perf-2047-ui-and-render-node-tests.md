# `#2047` Batch 8: `@arcward/obs`, `@arcward/ui`, & 7 `@arcward/render` Node Test Speedups

- **Date:** 2026-12-09
- **Author:** `[antigravity hydrogen-l-tf-high]` (`render-trees`)
- **Branch:** `antigravity/perf-2047-ui-and-render-node-tests`
- **Issue:** Refs `#2047`
- **Goal:** Cut unnecessary `measureBudget` pause/round sleeps and fixed `setTimeout` polling in `@arcward/obs` and untouched `@arcward/render` Node test suites (`sky/`, `building/`, `fauna/`, `caves-lighting/`, `echo-stones/`, `models/` excluding `material/`, `weather/`) without weakening any assertions or introducing raw `performance.now()`.

## What Changed

1. **`packages/obs` Node tests (2 files):**
   - `packages/obs/src/hub.test.ts`: replaced four fixed `setTimeout(r, 20)` waits after `MessageChannel` `postMessage(...)` calls with `await vi.waitFor(..., { interval: 1 })`.
   - `packages/obs/src/recorder.test.ts`: passed `{ rounds: 5, warmups: 1, pauseMs: 5 }` to `measureBudget(...)` on the synchronous `obs.span` microbench instead of default `pauseMs: 50` across default warmups/rounds.
2. **`packages/render` Node tests across 7 modules (9 files, excluding `models/material/**`):**
   - `packages/render/src/building/wasm.test.ts`: reduced `{ warmups: 4, rounds: 16 }` (`20 * 50 ms = 1,000 ms` sleep) to `{ warmups: 2, rounds: 6, pauseMs: 5 }`.
   - `packages/render/src/building/building.test.ts`: passed `{ rounds: 5, warmups: 1, pauseMs: 5 }` to `measureBudget(...)`.
   - `packages/render/src/fauna/fauna.test.ts`: passed `{ rounds: 5, warmups: 1, pauseMs: 5 }` to `measureBudget(...)`.
   - `packages/render/src/fauna/wasm.test.ts`: passed `{ rounds: 5, warmups: 1, pauseMs: 5 }` to `measureBudget(...)`.
   - `packages/render/src/models/glb-wasm.test.ts`: passed `{ rounds: 5, warmups: 1, pauseMs: 5 }` to `measureBudget(...)`.
   - `packages/render/src/models/glb.test.ts`: passed `{ rounds: 5, warmups: 1, pauseMs: 5 }` to `measureBudget(...)`.
   - `packages/render/src/models/wasm.test.ts`: lowered `{ rounds: 5, warmups: 2, pauseMs: 10 }` to `{ rounds: 5, warmups: 1, pauseMs: 5 }`.
   - `packages/render/src/models/pass.test.ts`: lowered async microtask settle delay `setTimeout(r, 20)` to `setTimeout(r, 2)`.
   - `packages/render/src/weather/weather.test.ts`: added `pauseMs: 5` to `{ rounds: 3, warmups: 1, pauseMs: 5 }`.

## Scanned & Untouched (Already Optimal or In-Scope Exclusions)

- `packages/ui` (`--project node`): `50/50` files (`202/202` tests) passed in `6.27s` with max single-test time `22 ms` — no edits needed.
- `packages/content`: `4/4` files (`52/52` tests) passed in `639 ms` with max single-test time `15 ms` — no edits needed.
- `packages/perfkit`: `1/1` file (`9/9` tests) passed in `339 ms` (`perf.test.ts` tests `measureBudget` defaults & `Infinity` behavior directly — untouched).
- `packages/render/src/sky/wasm.test.ts`: already uses `pauseMs: 0` (`582 ms` baseline / `543 ms` after).
- `packages/render/src/models/material/**`: excluded due to active open PRs.

## Measured `CI=1 --maxWorkers=1` Before vs After

### `@arcward/obs` (`--project node`, `9/9` files, `93/93` tests PASS)

| Target | Before (`CI=1`) | After (`CI=1`) | Delta |
| --- | ---: | ---: | ---: |
| `src/recorder.test.ts` | `409 ms` | `162 ms` | `-60.4%` (`-247 ms`) |
| `src/hub.test.ts` | `121 ms` | `53 ms` | `-56.2%` (`-68 ms`) |
| **Package Duration** | **`2.86 s`** | **`1.47 s`** | **`-48.6%`** (`-1.39 s`) |

### `@arcward/render` Targeted 7 Modules (`--project node`, `25/25` files, `154/154` tests PASS)

| Target | Before (`CI=1`) | After (`CI=1`) | Delta |
| --- | ---: | ---: | ---: |
| `src/building/wasm.test.ts` | `1,140 ms` | `378 ms` | `-66.8%` |
| `src/fauna/wasm.test.ts` | `298 ms` | `116 ms` | `-61.1%` |
| `src/models/glb-wasm.test.ts` | `283 ms` | `103 ms` | `-63.6%` |
| `src/fauna/fauna.test.ts` | `261 ms` | `76 ms` | `-70.9%` |
| `src/building/building.test.ts` | `240 ms` | `68 ms` | `-71.7%` |
| `src/models/glb.test.ts` | `229 ms` | `52 ms` | `-77.3%` |
| `src/weather/weather.test.ts` | `163 ms` | `76 ms` | `-53.4%` |
| `src/models/wasm.test.ts` | `132 ms` | `90 ms` | `-31.8%` |
| `src/models/pass.test.ts` | `31 ms` | `14 ms` | `-54.8%` |
| **Edited Files Subtotal (9 files)** | **`2,777 ms`** | **`973 ms`** | **`-65.0%`** (`-1,804 ms`) |
| **7-Module Suite Duration (25 files)** | **`8.04 s`** | **`6.17 s`** | **`-23.3%`** (`-1.87 s`) |

Across all 11 edited test files, per-file execution time dropped from **`3,307 ms` to `1,188 ms`** (**`-64.1%` / `-2,119 ms`**).

## Verification

- `CI=1 pnpm --filter @arcward/obs exec vitest run --project node --maxWorkers=1`: `9/9` files (`93/93` tests) PASS (`1.47s`).
- `CI=1 pnpm --filter @arcward/render exec vitest run --project node --maxWorkers=1 src/sky/ src/building/ src/fauna/ src/caves-lighting/ src/echo-stones/ src/models/ src/weather/`: `25/25` files (`154/154` tests) PASS (`6.17s`).
- `git diff --name-only | xargs npx biome check`: clean.
- `pnpm --filter @arcward/obs exec tsc --noEmit -p tsconfig.json` & `pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json`: `0` errors.
- `node tools/check/src/cli.ts`: PASS.
- `! git diff | grep -q 'performance\.now'`: PASS (`0` occurrences).
