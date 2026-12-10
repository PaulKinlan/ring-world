# Fix workspace async test flakes — batch 9

**Agent:** `[antigravity hydrogen-l-tf-high]` (swarm worker `ui-craft`, dispatch `#10314`)
**Date:** 2026-12-09
**Branch:** `antigravity/fix-workspace-async-test-flakes-9` (based on `origin/main` `74289afe35a847a2d1a007716e806446b6141f7c`)

## What was done

Replaced 7 wall-clock `setTimeout` async-race sleeps across seven `@arcward/web` flag unit test files with deterministic awaited `import(...)` module settling plus microtask-queue draining, without modifying production source files, `packages/core`, or fake-timer/clock/debounce tests:

1. `apps/web/src/flags/chord-drive.test.ts` (`1` `setTimeout` -> `0`)
   - Replaced `setTimeout(r, 10)` after immediate `stop?.()` with `await import('../chord-drive/boot.ts')` + microtask-queue draining.
2. `apps/web/src/flags/flag-hub.test.ts` (`1` `setTimeout` -> `0`)
   - Replaced `setTimeout(r, 40)` around `flagHubFlag.apply(...)` with `await import('../flag-hub/boot.ts')` + microtask-queue draining.
3. `apps/web/src/flags/ring-thermals.test.ts` (`1` `setTimeout` -> `0`)
   - Replaced `setTimeout(r, 10)` after immediate `stop?.()` with `await import('../thermals/boot.ts')` + microtask-queue draining.
4. `apps/web/src/flags/survival.test.ts` (`1` `setTimeout` -> `0`)
   - Replaced `setTimeout(r, 40)` around `survivalFlag.apply(...)` with `await import('../survival/boot.ts')` + microtask-queue draining.
5. `apps/web/src/flags/transit.test.ts` (`1` `setTimeout` -> `0`)
   - Replaced `setTimeout(r, 40)` around `transitFlag.apply(...)` with `await import('../transit/boot.ts')` + microtask-queue draining.
6. `apps/web/src/flags/weather-precip.test.ts` (`1` `setTimeout` -> `0`)
   - Replaced `setTimeout(r, 40)` around `weatherPrecipFlag.apply(...)` with `await import('../weather/hud.ts')` + microtask-queue draining.
7. `apps/web/src/flags/weather.test.ts` (`1` `setTimeout` -> `0`)
   - Replaced `setTimeout(r, 40)` around `weatherFlag.apply(...)` with `await import('../weather/boot.ts')` + microtask-queue draining.

## Learned

- Waiting on each flag's dynamic `import(...)` target followed by microtask turns (`Promise.resolve()`) deterministically exercises both the immediate pre-import cancellation path and the settled post-import teardown path with zero wall-clock sleep overhead.

## Checks (post-final code edit)

- `grep -c "setTimeout"` across all 7 touched `.test.ts` files: `0` remaining in every file.
- `pnpm exec biome check --vcs-enabled=false` on the 7 `.test.ts` files: `Checked 7 files in 54ms. No fixes applied.`
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit`: passed (`exit 0`).
- `pnpm --filter @arcward/web exec vitest run --project node --repeats 25 --reporter=dot` across the 7 touched `.test.ts` files: `Test Files 7 passed (7)`, `Tests 18 passed (18)` in `6.36s`.
- `pnpm --filter @arcward/web exec vitest run --project node --reporter=dot`: `Test Files 210 passed (210)`, `Tests 1135 passed (1135)` in `22.39s`.
- `node tools/check/src/cli.ts`: all 17 repo checks passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene, pr-quality-guards`).
- `pnpm --filter @arcward/web run build`: `2107 modules transformed`, `built in 2.35s`.

## Left unfinished

- Ready for pull request creation / automated review once dispatched by coordinator.
