# Fix workspace async test flakes — batch 7

**Agent:** `[antigravity hydrogen-l-tf-high]` (swarm worker `ui-craft`, dispatch `#10223` Step 2)
**Date:** 2026-12-09
**Branch:** `antigravity/fix-workspace-async-test-flakes-7` (based on `origin/main` `3ecb7f6298740d9f4b52a141a5fab3b4c8718941`)

## What was done

Replaced 9 wall-clock `setTimeout` async-race waits across six `@arcward/web` unit test files with deterministic synchronization (`vi.waitFor`, awaited dynamic `import()` promises, and microtask-queue draining), without modifying production source files, `packages/core`, or fake-timer/clock/debounce tests:

1. `apps/web/src/flags/crash-replay.test.ts` (`1` `setTimeout` -> `0`)
   - Replaced `setTimeout(r, 10)` after `fake.emitFromSim('crashReplay', ...)` with `vi.waitFor(() => { expect(copied).toEqual(['TkVXX1RSQUNF']); })`.
2. `apps/web/src/flags/underground-caves.test.ts` (`2` `setTimeout` -> `0`)
   - Replaced the custom `while (!pred())` `setTimeout(r, 10)` polling helper with `vi.waitFor(() => { expect(pred(), label).toBe(true); }, { interval: 1, timeout: timeoutMs })`.
   - Replaced `setTimeout(r, 40)` after `stopImmediate?.()` with `await import('../underground-caves/boot.ts')` + microtask-queue draining (`Promise.resolve()` loop).
3. `apps/web/src/flags/app-atlas-store.test.ts` (`1` `setTimeout` -> `0`)
   - Replaced `setTimeout(resolve, 20)` after early `dispose?.()` with `await import('../atlas-store/boot.ts')` + microtask-queue draining before asserting `listeners.size === 0` and `send` not called.
4. `apps/web/src/journal/store.test.ts` (`1` `setTimeout` -> `0`)
   - Replaced `setTimeout(r, 10)` before `expect(secondFlushResolved).toBe(false)` with explicit `Promise.resolve()` microtask-queue draining.
5. `apps/web/src/flags/builders-gate-and-rim-launch-plumes.test.ts` (`2` `setTimeout` -> `0`)
   - Replaced both `setTimeout(r, 20)` waits around `flagObj.apply(...)` with `await import('../builders-gate/boot.ts')`, `await import('../rim-launch-plumes/boot.ts')`, and microtask-queue draining.
6. `apps/web/src/flags/ecology.test.ts` (`2` `setTimeout` -> `0`)
   - Replaced both `setTimeout(r, 40)` dynamic-import settle waits with `await import('../ecology/boot.ts')` + microtask-queue draining.

## Learned

- Dynamic-import feature-flag tests that verify teardown either before or after `import(...)` resolves can settle the module import promise and subsequent `.then(...)` continuations deterministically by awaiting the target module `import(...)` + microtask turns rather than sleeping 20–40 ms.

## Checks (post-final code edit)

- `grep -c "setTimeout"` across all 6 touched `.test.ts` files: `0` remaining in every file.
- `pnpm exec biome check --vcs-enabled=false` on the 6 `.test.ts` files: `Checked 6 files in 28ms. No fixes applied.`
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit`: passed (`exit 0`).
- `pnpm --filter @arcward/web exec vitest run --project node --repeats 25 --reporter=dot` across the 6 touched `.test.ts` files: `Test Files 6 passed (6)`, `Tests 35 passed (35)` in `4.32s`.
- `pnpm --filter @arcward/web exec vitest run --project node --reporter=dot`: `Test Files 208 passed (208)`, `Tests 1123 passed (1123)` in `12.40s`.
- `node tools/check/src/cli.ts`: all 17 repo checks passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene, pr-quality-guards`).
- `pnpm --filter @arcward/web run build`: `2089 modules transformed`, `built in 1.30s`.

## Left unfinished

- Ready for pull request creation / automated review once dispatched by coordinator.
