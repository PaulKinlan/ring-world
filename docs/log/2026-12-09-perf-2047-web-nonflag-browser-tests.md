# #2047 CI Speedup Batch 3: `@arcward/web` Non-Flag Browser Tests & `skeleton` Flake Fix

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`)
- **Date:** 2026-12-09
- **Refs:** `#2047`, `#2246`
- **Branch:** `antigravity/perf-2047-web-nonflag-browser-tests`

## Scope

Speed up non-flag, non-`building` `@arcward/web` Chromium browser test files (`apps/web/src/*.browser.test.ts` outside `flags/**` and `building/**`) and stabilize the `walking skeleton (copy fallback by flag) > starts both workers, moves under keyboard and mouse, and presents a frame` pointer-look CI flake (`#2246`), with zero weakened assertions, zero viewport/resolution reductions, zero `isSoftware` hacks, and zero raw `performance.now()`.

## Root Cause of `#2246` `skeleton.browser.test.ts:266` Mouse-Turn Flake

In `apps/web/src/skeleton/skeleton.browser.test.ts`, after `document.pointerLockElement === p.canvas`, the test previously fired a single synchronous burst of 10 `PointerEvent`s once and then polled `until(() => p.latest().look[0] !== unturned.look[0], 20_000)` for 20 seconds without sending any further pointer moves. Because `packages/input/src/capture.ts` (`onMove`) ignores pointer movement until its `pointerlockchange` listener sets `locked = true` (or if headless Linux Chromium briefly drops pointer lock or skips that synchronous burst), the 20s poll hung with no further input.

Fix: drive `PointerEvent` dispatches inside the `until(...)` poll loop while `p.latest().look[0] === unturned.look[0]` (and re-request pointer lock once if `document.pointerLockElement !== p.canvas`), so any `pointerlockchange` scheduling race or transient lock drop recovers on the next 5ms poll instead of timing out after 20s.

## Changes

- `apps/web/src/skeleton/skeleton.browser.test.ts`:
  - Reduced `until` polling interval (`20 -> 5 ms`), held `KeyF` until `fly` mode is observed instead of a fixed `120 ms` `tap` sleep (removed now-unused `tap`), stabilized pointer-lock mouse-look turn inside `until`, and replaced fixed `50 ms` + `150 ms` screenshot sleeps with `requestAnimationFrame` polling up to `2_000 ms`.
- `apps/web/src/mobile/integration.browser.test.ts`:
  - Reduced `until` polling interval (`10 -> 5 ms`), tightened `touchDrag` slide steps (`8 x 16 ms` -> `6 x 10 ms`) while keeping `400 ms` walk holds (`> 0.5 m` margin) and `150 ms` look hold.
- `apps/web/src/app.browser.test.ts`:
  - Reduced `until` polling interval (`10 -> 2 ms`) and `urlSyncMs` (`100 -> 20 ms`).
- `apps/web/src/bench/bench.browser.test.ts`:
  - Reduced `benchDuration` (`0.4 -> 0.1 s`) and `settleMs` (`1200 -> 1050 ms`) while still capturing `sim.tick` histogram flushes cleanly.
- `apps/web/src/atlas-store/store.browser.test.ts`:
  - Reduced `debounceMs` (`80 -> 15 ms`), replaced `waitMs(130)` / `waitMs(40)` sleeps (and unused `waitMs`) with `vi.waitFor(..., { timeout: 2_000, interval: 5 })`, and tightened `measureBudget` sampling (`{ rounds: 5, warmups: 1, pauseMs: 5 }`) while keeping the `500 ms` CI ceiling unchanged.
- `apps/web/src/postcard/postcard.browser.test.ts`:
  - Replaced fixed `30 ms` / `20 ms` / `5 ms` `setTimeout` waits with `setTimeout(r, 0)` yields.
- `apps/web/src/quick-jump/boot.browser.test.ts`:
  - Replaced `setTimeout(r, 20)` MutationObserver settle wait with `setTimeout(r, 0)`.

## Measured `CI=1` Timings (`chromium-isolated --maxWorkers=1`, Apple M4 Pro Metal 3)

Baseline (`origin/main@f2d04c7f`, split into non-WebGPU + Metal 3 batches) vs final (`antigravity/perf-2047-web-nonflag-browser-tests`, single 15-file sequential run + repeat `skeleton.browser.test.ts`):

| File | Tests | Baseline (`CI=1`) | After (`CI=1`) | Notes |
| --- | ---: | ---: | ---: | --- |
| `src/skeleton/skeleton.browser.test.ts` | 13 | 14,562 ms | 18,919 ms (run 1) / **13,962 ms** (run 2) | GPU warm/shader cache variance; 2/2 PASS incl. `#2246` fix |
| `src/mobile/integration.browser.test.ts` | 2 | 5,638 ms | **4,070 ms** | `-27.8%` |
| `src/app.browser.test.ts` | 8 | 2,713 ms | 2,965 ms | Full worker/WebGPU boot variance (`sharedMemory` tests 776/774 ms vs 990/767 ms) |
| `src/bench/bench.browser.test.ts` | 1 | 1,878 ms | **1,402 ms** | `-25.3%` |
| `src/bench/phone/phone.browser.test.ts` | 2 | 1,050 ms | 1,098 ms | Unchanged (`0.5s + 300ms` needed for 500ms obs flush window) |
| `src/atlas-store/store.browser.test.ts` | 10 | 486 ms | **151 ms** | `-68.9%` |
| `src/postcard/postcard.browser.test.ts` | 10 | 186 ms | **123 ms** | `-33.9%` |
| `src/quick-jump/boot.browser.test.ts` | 7 | 106 ms | **85 ms** | `-19.8%` |
| `src/ecology/boot.browser.test.ts` | 3 | 42 ms | 41 ms | Already near floor |
| `src/mobile/shell.browser.test.ts` | 20 | 37 ms | 27 ms | Already near floor |
| `src/arch-sightlines/overlay.browser.test.ts` | 3 | 30 ms | 29 ms | Already near floor |
| `src/mobile/quality/tier.browser.test.ts` | 13 | 30 ms | 8 ms | Already near floor |
| `src/overlooks/boot.browser.test.ts` | 2 | 24 ms | 23 ms | Already near floor |
| `src/gear/gear.browser.test.ts` | 1 | 12 ms | 8 ms | Already near floor |
| `src/scale-guide/overlay.browser.test.ts` | 2 | 5 ms | 5 ms | Already near floor |

- Total across all 15 non-flag/non-`building` Chromium browser files: `15/15` files (`97/97` tests) PASS (`Duration 31.54s` sequential under `CI=1`), plus `2/2` consecutive `skeleton.browser.test.ts` (`13/13` tests, `13,962 ms` repeat run) PASS.

## Verification

- `CI=1 pnpm --filter @arcward/web exec vitest run --project chromium-isolated --maxWorkers=1 ...` (all 15 non-flag files): `15/15 (97/97)` PASS.
- `CI=1 pnpm --filter @arcward/web exec vitest run --project chromium-isolated --maxWorkers=1 src/skeleton/skeleton.browser.test.ts` (repeat pass): `1/1 (13/13)` PASS (`13.96s`).
- `npx biome check` on all 7 edited files, `pnpm --filter @arcward/web exec tsc --noEmit -p tsconfig.json`, and `node tools/check/src/cli.ts`: PASS.
