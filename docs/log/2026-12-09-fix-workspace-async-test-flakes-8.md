# Fix workspace async test flakes — batch 8

**Agent:** `[antigravity hydrogen-l-tf-high]` (swarm worker `ui-craft`, dispatch `#10262` Step 2)
**Date:** 2026-12-09
**Branch:** `antigravity/fix-workspace-async-test-flakes-8` (based on `origin/main` `dd78d80bd68cfcd2fadbc17d39f9892886be424f`)

## What was done

Replaced 7 wall-clock `setTimeout` async-race sleeps across six `@arcward/web` unit test files with deterministic synchronization (`vi.waitFor`, awaited dynamic `import()` promises, and microtask-queue draining), without modifying production source files, `packages/core`, or fake-timer/clock/debounce tests:

1. `apps/web/src/flag-hub/catalog.test.ts` (`1` `setTimeout` -> `0`)
   - Replaced the 20-step `setTimeout(r, 10)` polling loop waiting for `attachFlagHub`'s dynamic `import('../skeleton/flags.ts')` catalog emission with `vi.waitFor(...)`.
2. `apps/web/src/flags/lore-decoder.test.ts` (`2` `setTimeout` -> `0`)
   - Replaced both `setTimeout(r, 40)` waits around `loreDecoderFlag.apply(...)` with `await import('../lore-decoder/boot.ts')` + microtask-queue draining.
3. `apps/web/src/flags/building.test.ts` (`1` `setTimeout` -> `0`)
   - Replaced `setTimeout(r, 40)` around `buildingFlag.apply(...)` with `await import('../building/boot.ts')` + microtask-queue draining.
4. `apps/web/src/flags/caves-lighting.test.ts` (`1` `setTimeout` -> `0`)
   - Replaced `setTimeout(r, 40)` around `cavesLightingFlag.apply(...)` with `await import('../caves-lighting/boot.ts')` + microtask-queue draining.
5. `apps/web/src/flags/fauna.test.ts` (`1` `setTimeout` -> `0`)
   - Replaced `setTimeout(r, 40)` around `faunaFlag.apply(...)` with `await import('../fauna/boot.ts')` + microtask-queue draining.
6. `apps/web/src/flags/terminator-weather.test.ts` (`1` `setTimeout` -> `0`)
   - Replaced `setTimeout(r, 40)` after `abortedUnconfigure?.()` with `await import('../weather-terminator/boot.ts')` + microtask-queue draining.

## Learned

- Replacing polling loops (`for (let i = 0; i < 20; i++) ... setTimeout(r, 10)`) and fixed 40 ms dynamic-import settle sleeps with `vi.waitFor(...)` and `await import(...)` + microtask turns eliminates timing variance while guaranteeing the dynamic-import `.then(...)` continuations actually execute before teardown assertions run.

## Checks (post-final code edit)

- `grep -c "setTimeout"` across all 6 touched `.test.ts` files: `0` remaining in every file.
- `pnpm exec biome check --vcs-enabled=false` on the 6 `.test.ts` files: `Checked 6 files in 185ms. No fixes applied.`
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit`: passed (`exit 0`).
- `pnpm --filter @arcward/web exec vitest run --project node --repeats 25 --reporter=dot` across the 6 touched `.test.ts` files: `Test Files 6 passed (6)`, `Tests 23 passed (23)` in `9.84s`.
- `pnpm --filter @arcward/web exec vitest run --project node --reporter=dot`: `Test Files 210 passed (210)`, `Tests 1135 passed (1135)` in `62.83s`.
- `node tools/check/src/cli.ts`: all 17 repo checks passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene, pr-quality-guards`).
- `pnpm --filter @arcward/web run build`: `2107 modules transformed`, `built in 2.96s`.

## Left unfinished

- Ready for pull request creation / automated review once dispatched by coordinator.
