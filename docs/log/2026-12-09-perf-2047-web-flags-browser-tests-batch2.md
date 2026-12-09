# Session Log: Accelerate Remaining `@arcward/web` Non-GPU Flag Browser Tests (Batch 2, #2047)

- **Date:** 2026-12-09
- **Agent:** `[antigravity hydrogen-l-tf-high]` (`light`)
- **Branch:** `antigravity/perf-2047-web-flags-browser-tests-batch2` (`Refs #2047`)
- **Scope:** Batch 2 across the `15` non-GPU `apps/web/src/flags/*.browser.test.ts` files not touched in Batch 1 (`6` modified, `9` already event-driven without `startSkeleton`/`setTimeout`/`vi.waitFor`; `0` runtime `flags/*.ts`, `instant-class-switch.browser.test.ts`, `core`, `index.ts`, or workflow edits).

## Changes (Zero Assertion Weakening, Full Isolation Preserved)

1. **`apps/web/src/flags/physical-artifacts.browser.test.ts`**
   - Replaced `await new Promise((r) => setTimeout(r, 40))` in the async startup race test with deterministic `await import('../artifacts/boot.ts'); await Promise.resolve();`.
   - Replaced `await new Promise((r) => setTimeout(r, 20))` post-deferred-load yield with `await new Promise((r) => setTimeout(r, 0))`.
   - Added `{ interval: 5 }` to all `4` `vi.waitFor` polls.
2. **`apps/web/src/flags/transit.browser.test.ts`**
   - Replaced `await new Promise((r) => setTimeout(r, 20))` on ring-switch teardown with `await vi.waitFor(..., { interval: 5 })`.
3. **`apps/web/src/flags/field-journal.browser.test.ts`**
   - Added `{ interval: 5 }` to all `4` `vi.waitFor` polls.
4. **`apps/web/src/flags/world-markings.browser.test.ts`**
   - Replaced the `3` `flushPort()` `setTimeout(r, 20)` waits (`60 ms`) with `await vi.waitFor(..., { interval: 5 })` directly on the `renderBatches.at(-1)` assertions.
5. **`apps/web/src/flags/survival.browser.test.ts`**
   - Added `{ interval: 5 }` to `vi.waitFor`.
6. **`apps/web/src/flags/terminator-weather.browser.test.ts`**
   - Replaced the manual `while (viewListeners.size === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10))` loop with `await vi.waitFor(..., { timeout: 3_000, interval: 5 })`.

## Measured Before vs. After Timings (`chromium-isolated`, `--reporter=verbose`)

| File | Tests | Before (`ms`) | After (`ms`) | Notes |
| --- | ---: | ---: | ---: | --- |
| `physical-artifacts.browser.test.ts` | 3 | 441 (`373+42+26`) | 242 (`230+7+5`) | Startup race `42 -> 7 ms`; deferred load `26 -> 5 ms` |
| `transit.browser.test.ts` | 2 | 408 (`287+121`) | 326 (`216+110`) | `410 ms` in copy-mode verification |
| `field-journal.browser.test.ts` | 1 | 111 | 49 | `-55.9%` (`50 ms` copy mode) |
| `world-markings.browser.test.ts` | 1 | 88 | 40 | `-54.5%` (`52 ms` copy mode) |
| `survival.browser.test.ts` | 3 | 65 (`55+8+2`) | 23 (`10+12+1`) | `-64.6%` (`36 ms` copy mode) |
| `terminator-weather.browser.test.ts` | 1 | 13 | 12 | `11 ms` copy mode; removed manual sleep loop |

- **15 non-GPU Batch 2 files (`--project chromium-isolated --reporter=verbose`):** `15/15` files, `24/24` tests PASS in `2.89s` (vs. `3.77s` baseline; `tests` share ~`0.43s`).
- **`vitest.copy.config.ts --project chromium`:** `6/6` modified files PASS before final null-narrowing fix (`4.41s`), and `transit.browser.test.ts` (`2/2` PASS, `410 ms` tests / `1.69s` total) re-verified after final edit.
- Note: the remaining GPU-backed `apps/web/src/flags/instant-class-switch.browser.test.ts` was left untouched (`0` GPU locks); it contains `2` bare `pathname: '/r/amber-hollow'` boots and `12` default `vi.waitFor` polls if scheduled for a GPU-locked follow-up.

## Verification (Post-Final-Edit)

- `pnpm exec biome check apps/web/src/flags`: `111` files checked, `0` errors
- `pnpm --filter @arcward/web exec tsc --noEmit`: PASS
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web exec vitest run --project node`: `127/127` files, `626/626` tests PASS (`10.82s`)
- `pnpm --filter @arcward/web run build`: PASS (`671ms`)
- `pnpm exec turbo run typecheck lint --affected`: `44/44` PASS (`1.371s`)
- `grep -rn "performance\.now" apps/web/src/flags/*.test.ts`: `0` occurrences
