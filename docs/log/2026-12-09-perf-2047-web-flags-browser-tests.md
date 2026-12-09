# Session Log: Accelerate `@arcward/web` Flag Browser Tests (#2047)

- **Date:** 2026-12-09
- **Agent:** `[antigravity hydrogen-l-tf-high]` (`light`)
- **Branch:** `antigravity/perf-2047-web-flags-browser-tests` (`Refs #2047`)
- **Scope:** `apps/web/src/flags/*.browser.test.ts` (`6` slowest non-GPU mocked-worker browser suites; `0` runtime `apps/web/src/flags/*.ts` edits, `0` core/workflow/index edits)

## Root Cause Found

All `6` slowest non-GPU `apps/web/src/flags/*.browser.test.ts` files were booting `startSkeleton(...)` on bare ring paths (`pathname: '/r/amber-hollow'` or `'/r/flag-marker-test'`) without a sector or `?alt=`. In `apps/web/src/app.ts` (`app.address.sector === undefined && place.altM === undefined`), bare ring paths spawn a real short-lived `start-view` Web Worker (`integration/start-view-client.ts`) and run worldgen start-view search on every test boot—even though every one of these `FakeWorker` suites emits synthetic `sim` messages or tests UI/controller wiring directly without inspecting bare-ring start-view search results.

Additionally:
- `apps/web/src/flags/worldgen-notable-features.browser.test.ts` called `startSkeleton(opts)` without narrowing the flag array (`[notableFeaturesFlag]`) and slept for a fixed `setTimeout(r, 120)` instead of polling `vi.waitFor(..., { interval: 5 })`.
- `vi.waitFor` polls across `audio-soundscape`, `craft`, `ui-adaptive-scrim`, `models`, and `ui-onboarding-and-privacy` defaulted to `50 ms` (or `10 ms`) intervals.

## Changes (Zero Assertion Weakening, Full Per-Test Isolation Preserved)

1. **`apps/web/src/flags/ui-onboarding-and-privacy.browser.test.ts`**
   - Added valid ring sector `/ba-bil` (`pathname: '/r/amber-hollow/ba-bil'`) on the `7` valid-ring `startSkeleton` boots (leaving the invalid-sector warning test at `/r/amber-hollow/not-a-valid-sector-name/0,0` untouched so bare-ring warning fallback remains covered).
   - Tightened `vi.waitFor` polling intervals from `10 ms` to `5 ms`.
2. **`apps/web/src/flags/audio-soundscape.browser.test.ts`**
   - Updated both `startSkeleton` calls to `pathname: '/r/amber-hollow/ba-bil'` and set `{ interval: 5 }` on `vi.waitFor`.
3. **`apps/web/src/flags/craft.browser.test.ts`**
   - Updated both `startSkeleton` calls to `pathname: '/r/amber-hollow/ba-bil'`, added `interval: 5` to `waitForSelector`, and added `{ interval: 5 }` to all `4` `vi.waitFor` checks.
4. **`apps/web/src/flags/ui-adaptive-scrim.browser.test.ts`**
   - Updated `startSkeleton` to `pathname: '/r/amber-hollow/ba-bil'` and added `interval: 5` to all `4` `vi.waitFor` checks.
5. **`apps/web/src/flags/models.browser.test.ts`**
   - Updated the first two `startSkeleton` calls to `pathname: '/r/amber-hollow/ba-bil'` (the third already uses `/r/kulnon-berosrus/ba-bil/-127.501,11.763`) and added `{ interval: 5 }` to all `4` `vi.waitFor` checks.
6. **`apps/web/src/flags/worldgen-notable-features.browser.test.ts`**
   - Updated `startSkeleton` to `pathname: '/r/flag-marker-test/ba-bil'` and passed `[notableFeaturesFlag]` explicitly.
   - Replaced `await new Promise((r) => setTimeout(r, 120))` with `await vi.waitFor(() => { expect(overlay?.width).toBeGreaterThan(0); }, { interval: 5 })`.

## Measured Before vs. After Timings (`chromium-isolated`)

| File | Tests | Before (`ms`, 10-file baseline) | After (`ms`, 21-file run) | After (`ms`, 6-file `--reporter=verbose` test sum) | Speedup (21-file vs baseline) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `ui-onboarding-and-privacy.browser.test.ts` | 10 | 7,768 | 1,026 | 751 | 7.6x (`-86.8%`) |
| `audio-soundscape.browser.test.ts` | 2 | 2,398 | 42 | 46 | 57.1x (`-98.2%`) |
| `craft.browser.test.ts` | 2 | 2,175 | 350 | 318 | 6.2x (`-83.9%`) |
| `ui-adaptive-scrim.browser.test.ts` | 3 | 1,944 | 557 | 551 | 3.5x (`-71.3%`) |
| `models.browser.test.ts` | 3 | 1,856 | 117 | 113 | 15.9x (`-93.7%`) |
| `worldgen-notable-features.browser.test.ts` | 1 | 1,290 (`487` in 21-file) | 5 | 3 | 258.0x (`-99.6%`) |

- **21 non-GPU `src/flags/*.browser.test.ts` (`--project chromium-isolated --exclude src/flags/instant-class-switch.browser.test.ts`):** `21/21` files, `45/45` tests PASS in `4.67s` (`import 57%, tests 25%, worker 18%`).
- **6 modified files (`--project chromium-isolated --reporter=verbose`):** `6/6` files, `21/21` tests PASS in `3.24s`.
- **6 modified files (`-c vitest.copy.config.ts --project chromium`):** `6/6` files, `21/21` tests PASS in `2.64s` (`ui-onboarding-and-privacy`: `718ms`, `ui-adaptive-scrim`: `551ms`, `worldgen-notable-features`: `4ms`).

## Verification

- `pnpm exec biome check apps/web/src/flags`: `111` files checked, `0` errors
- `pnpm --filter @arcward/web exec tsc --noEmit`: PASS
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web exec vitest run --project node`: `127/127` files, `616/616` tests PASS (`14.70s`)
- `pnpm --filter @arcward/web run build`: PASS (`867ms`)
- `pnpm exec turbo run typecheck lint --affected`: `42/42` PASS (`2.14s`)
- `grep -rn "performance\.now" apps/web/src/flags/*.test.ts`: `0` occurrences
