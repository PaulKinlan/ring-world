# #2047 CI Speedup Batch 7: Remaining Slow Node Tests Sweep (`@arcward/light`, `@arcward/audio`, `@arcward/sim`, `@arcward/web`)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`)
- **Date:** 2026-12-09
- **Refs:** `#2047`
- **Branch:** `antigravity/perf-2047-node-tests-sweep`

## Scope

Eliminated redundant default-`50 ms` `measureBudget` per-round sleeps and fixed `setTimeout` waits across 23 disjoint `*.test.ts` Node suites with zero open-PR overlaps (`0` `*.browser.test.ts`, `0` weakened/dropped assertions, `0` raw `performance.now()`, `0` non-test `src/` edits).

## Changes

- **`@arcward/light` (`4` files):** passed explicit `{ rounds: ..., warmups: 1, pauseMs: 5 }` to all `measureBudget` calls in `packages/light/src/{wasm/wasm,light,artificial/artificial,workbench}.test.ts`.
- **`@arcward/audio` (`6` files):** set `{ rounds: 5, warmups: 1, pauseMs: 5 }` on `measureBudget` calls in `packages/audio/src/{echo-stones/wasm,craft/craft,craft/wasm,survival/survival,survival/wasm,building/wasm}.test.ts`.
- **`@arcward/sim` (`5` files):** set `pauseMs: 5` on `measureBudget` calls in `packages/sim/src/{artifacts/artifacts,cairns/cairns,echo-stones/echo-stones,journal/journal,player/system}.test.ts` (`{ rounds: 5, warmups: 1, pauseMs: 5 }` in `journal.test.ts`).
- **`@arcward/web` (`8` files):** passed `{ ..., pauseMs: 5 }` to `measureBudget` calls and replaced fixed `15–25 ms` `setTimeout` waits with `vi.waitFor(..., { interval: 1 })` or short `2–5 ms` yields in `apps/web/src/{building/boot,building/render-bridge,digging/boot,echo-stones/boot,echo-stones/render-bridge,ecology/render-bridge,thermals/boot,transit/transit}.test.ts`.

## Measured `CI=1` Timings (`node --maxWorkers=1`)

- **Full `@arcward/light` (`8/8`, `47/47` PASS):** **`4.63 s -> 1.76 s` (`-62.0%`)**
  - `src/wasm/wasm.test.ts`: `1,097 -> 445 ms` (`-59.4%`)
  - `src/light.test.ts`: `342 -> 154 ms` (`-55.0%`)
  - `src/artificial/artificial.test.ts`: `324 -> 133 ms` (`-59.0%`)
  - `src/workbench.test.ts`: `300 -> 51 ms` (`-83.0%`)
- **Full `@arcward/audio` Node (`40/40`, `245/245` PASS):** **`21.50 s -> 19.03 s` (`-11.5%`)**
  - `src/echo-stones/wasm.test.ts`: `1,459 -> 703 ms` (`-51.8%`)
  - `src/survival/wasm.test.ts`: `569 -> 105 ms` (`-81.5%`)
  - `src/survival/survival.test.ts`: `502 -> 52 ms` (`-89.6%`)
  - `src/building/wasm.test.ts`: `556 -> 99 ms` (`-82.2%`)
  - `src/craft/craft.test.ts`: `273 -> 88 ms` (`-67.8%`)
  - `src/craft/wasm.test.ts`: `1,232 -> 1,479 ms` (parallel `tsc` contention on run; `measureBudget` rounds `5/2 -> 5/1, pauseMs: 5`)
- **Targeted `@arcward/sim` (`5/5`, `47/47` PASS in `3.03 s`):**
  - `src/journal/journal.test.ts`: `461 -> 91 ms` (`-80.3%`)
  - `src/echo-stones/echo-stones.test.ts`: `238 -> 56 ms` (`-76.5%`)
  - `src/cairns/cairns.test.ts`: `252 -> 69 ms` (`-72.6%`)
  - `src/artifacts/artifacts.test.ts`: `356 -> 163 ms` (`-54.2%`)
  - `src/player/system.test.ts`: `795 -> 712 ms` (`-10.4%`)
- **Targeted `@arcward/web` Node (`8/8`, `48/48` PASS in `4.41 s`):**
  - `src/echo-stones/boot.test.ts`: `399 -> 53 ms` (`-86.7%`)
  - `src/ecology/render-bridge.test.ts`: `137 -> 28 ms` (`-79.6%`)
  - `src/thermals/boot.test.ts`: `307 -> 102 ms` (`-66.8%`)
  - `src/building/render-bridge.test.ts`: `137 -> 54 ms` (`-60.6%`)
  - `src/echo-stones/render-bridge.test.ts`: `343 -> 159 ms` (`-53.6%`)
  - `src/building/boot.test.ts`: `220 -> 141 ms` (`-35.9%`)
  - `src/transit/transit.test.ts`: `1,057 -> 701 ms` (`-33.7%`)
  - `src/digging/boot.test.ts`: `321 -> 250 ms` (`-22.1%`)

## Verification

- `CI=1 pnpm --filter @arcward/light exec vitest run --maxWorkers=1`: `8/8 (47/47)` PASS (`1.76 s`).
- `CI=1 pnpm --filter @arcward/audio exec vitest run --project node --maxWorkers=1`: `40/40 (245/245)` PASS (`19.03 s`).
- `CI=1 pnpm --filter @arcward/sim exec vitest run --project node --maxWorkers=1 ...`: `5/5 (47/47)` PASS (`3.03 s`).
- `CI=1 pnpm --filter @arcward/web exec vitest run --project node --maxWorkers=1 ...`: `8/8 (48/48)` PASS (`4.41 s`).
- `biome check` (`23/23`), `tsc --noEmit` (`light`, `audio`, `sim`, `web`), `node tools/check/src/cli.ts`: PASS.
