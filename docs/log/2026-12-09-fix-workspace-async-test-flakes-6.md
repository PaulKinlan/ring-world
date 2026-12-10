# Fix workspace async test flakes — batch 6

**Agent:** `[antigravity hydrogen-l-tf-high]` (swarm worker `ui-craft`, dispatch `#10187`)
**Date:** 2026-12-09
**Branch:** `antigravity/fix-workspace-async-test-flakes-6` (based on `origin/main` `820c6d17f1f082c7247dea47ba1c153d219c0184`)

## What was done

Replaced 27 wall-clock `setTimeout` async-race sleeps with deterministic synchronization (`vi.waitFor` and explicit microtask-queue draining) across six `@arcward/obs` and `@arcward/web` unit test files, without modifying production source files, `packages/core`, or fake-timer/clock/debounce tests:

1. `packages/obs/src/hub.test.ts` (6 `setTimeout` waits removed -> `0` remaining)
   - Replaced `setTimeout(r, 5)` before `hub.setContext({ address: 'seed:b' })` with `vi.waitFor(() => expect(nowEpoch()).toBeGreaterThan(before), { interval: 1 })`.
   - Replaced five `setTimeout(r, 20)` `MessageChannel` sink-delivery waits (`seen`, `seenDev`, `seenProd`, `writes`) with `vi.waitFor` assertions.
2. `apps/web/src/audio-director/audio-director.test.ts` (13 `setTimeout` waits removed -> `0` remaining)
   - Replaced all thirteen `setTimeout(r, 10)` waits after `fallbackCtrl.unlock()` (`AudioWorklet blocked` `Promise.reject` fallback checks across `habitat`, `traversal`, `storm`, `biome`, `beacons`, `water`, `cylinder`, `volcanic`, `glacier`/`desert`, `shelter`, `buildersGate`, `maglev`, and `soaringWind`) with `vi.waitFor` awaiting the handle reset (`null`) and `active: false` status transition.
3. `apps/web/src/atlas-store/store.test.ts` (3 `setTimeout` waits removed -> `0` remaining)
   - Replaced `setTimeout(r, 10)` / `setTimeout(r, 15)` waits for initial `load(keyA)`, ring switch `A -> B`, and `stop()` DB close with `vi.waitFor`.
4. `apps/web/src/artifacts/store.test.ts` (3 `setTimeout` waits removed -> `0` remaining)
   - Replaced `setTimeout(r, 10)` after `pagehide` dispatch with `vi.waitFor(() => expect(opfs.files.has(fileName)).toBe(true))`.
   - Replaced two `setTimeout(r, 10)` settle waits in the concurrent `flush()` serialization test with explicit `Promise.resolve()` microtask-queue draining before asserting `idleFlushResolved` and `secondFlushResolved` remain `false`.
5. `apps/web/src/cairns/store.test.ts` (1 `setTimeout` wait removed -> `0` remaining)
   - Replaced `setTimeout(r, 10)` after `pagehide` dispatch with `vi.waitFor(() => expect(opfs.files.has(fileName)).toBe(true))`.
6. `apps/web/src/world-markings/store.test.ts` (1 `setTimeout` wait removed -> `0` remaining)
   - Replaced `setTimeout(r, 10)` after `pagehide` dispatch with `vi.waitFor(() => expect(opfs.files.has(fileName)).toBe(true))`.

## Learned

- `attachAudioDirector` initially sets subsystem handles synchronously in `ensure*Started()` and asynchronously clears the handle and sets `active: false` when `created.ready` rejects; `vi.waitFor` checks the exact rejection transition instead of racing a 10 ms wall-clock timer.

## Checks (post-final code edit)

- `grep -c "setTimeout"` across all 6 touched `.test.ts` files: `0` remaining in every file.
- `pnpm exec biome check --vcs-enabled=false` on the 6 `.test.ts` files: `Checked 6 files in 82ms. No fixes applied.`
- `pnpm --filter @arcward/obs exec tsc -p tsconfig.json --noEmit` & `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit`: both passed (`exit 0`).
- `pnpm --filter @arcward/obs exec vitest run --project node --repeats 25 --reporter=dot src/hub.test.ts`: `Test Files 1 passed (1)`, `Tests 9 passed (9)` in `6.88s`.
- `pnpm --filter @arcward/web exec vitest run --project node --repeats 25 --reporter=dot` across the 5 `@arcward/web` `.test.ts` files: `Test Files 5 passed (5)`, `Tests 39 passed (39)` in `20.27s`.
- `pnpm --filter @arcward/obs exec vitest run --project node --reporter=dot`: `Test Files 9 passed (9)`, `Tests 93 passed (93)` in `539ms`.
- `pnpm --filter @arcward/web exec vitest run --project node --reporter=dot`: `Test Files 207 passed (207)`, `Tests 1115 passed (1115)` in `16.55s`.
- `node tools/check/src/cli.ts`: all 17 repo checks passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene, pr-quality-guards`).
- `pnpm --filter @arcward/web run build`: `2086 modules transformed`, `built in 1.10s`.

## Left unfinished

- Ready for pull request creation / automated review once dispatched by coordinator.
