# Fix web async test flakes — batch 5

**Agent:** `[antigravity gemini-flash-next]` (swarm worker `ui-craft`, dispatch `#10107`)
**Date:** 2026-12-09
**Branch:** `antigravity/fix-web-async-test-flakes-5` (based on `origin/main` `98dcc358c`)

## What was done

Replaced real wall-clock `setTimeout` async-race sleeps with deterministic synchronization (`vi.waitFor`, `MessagePort` delivery listeners, and microtask-queue draining) across six `@arcward/web` unit test files, without modifying production source files, `packages/core`, or fake-timer/clock/debounce tests:

1. `apps/web/src/starwell-beams/beams.test.ts`
   - Replaced dynamic-import boot wait after `flag.apply(app)` with `vi.waitFor` awaiting beam telemetry delivery (`receivedBeams.length > 0`).
   - Added a `portDeliveries` message listener on `ch.port2` and replaced three `setTimeout(15..25)` waits with `vi.waitFor` assertions on `portDeliveries` / received messages.
2. `apps/web/src/models/packer.test.ts`
   - Added a `portDeliveries` message listener on `channel.port2` and replaced four `setTimeout(r, 20)` waits around `attachModels`, craft telemetry publication, and `ctrl.stop()` verification with `vi.waitFor`.
3. `apps/web/src/integration/detmath-seed.test.ts`
   - Registered a `portMessages` `message` listener on `ch.port2` prior to `bootstrapSeededWorker` (queueing increments on a microtask so `onEarlyMessage`'s `stopImmediatePropagation()` does not mask delivery and completes before the count advances) and replaced the `setTimeout(r, 10)` sleep with `await vi.waitFor(() => expect(portMessages).toBeGreaterThanOrEqual(3))` before removing the listener and releasing `importGate`.
4. `apps/web/src/shared-world/shared-world.test.ts`
   - Replaced three `setTimeout(r, 15)` waits around `gateHold.release`, `pullCalls`, and `onlineEv` recovery with `vi.waitFor`.
   - Replaced the backoff no-fetch settle sleep with explicit microtask-queue draining (`Promise.resolve()` loop) before asserting no premature fetch occurred.
5. `apps/web/src/artifacts/boot.test.ts`
   - Replaced the `setTimeout(r, 10)` sleep after `resolveLoad(persistedSnap)` with `vi.waitFor` awaiting `state.lastDetail?.counts?.chime === 2`.
6. `apps/web/src/journal/boot.test.ts`
   - Replaced `setTimeout(r, 15)` waits around initial `resolveLoad` hydration and rejecting `store.load()` error recovery with `vi.waitFor` and microtask-queue settling.

## Learned

- `bootstrapSeededWorker` registers `onEarlyMessage` synchronously with `ev.stopImmediatePropagation?.()`, so a test delivery listener attached to `MessagePort` *after* `bootstrapSeededWorker` is suppressed on early messages; registering the counter before `bootstrapSeededWorker` and incrementing inside `queueMicrotask` cleanly observes both delivery and handler completion before `releaseImport()` runs.

## Checks (post-final code edit)

- `grep -c "setTimeout"` across all 6 touched `.test.ts` files: `0` remaining in every file.
- `pnpm exec biome check --vcs-enabled=false` on the 6 `.test.ts` files: `Checked 6 files in 53ms. No fixes applied.`
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit`: passed (`exit 0`).
- `pnpm --filter @arcward/web exec vitest run --project node --repeats 25 --reporter=dot` across the 6 touched `.test.ts` files: `Test Files 6 passed (6)`, `Tests 38 passed (38)` in `6.08s`.
- `pnpm --filter @arcward/web exec vitest run --project node --reporter=dot` (`@arcward/web` full node suite): `Test Files 206 passed (206)`, `Tests 1100 passed (1100)` in `15.52s`.
- `node tools/check/src/cli.ts`: all 17 repo checks passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene, pr-quality-guards`).
- `pnpm --filter @arcward/web run build`: `2052 modules transformed`, `built in 2.30s`.

## Left unfinished

- Ready for pull request creation / automated review once dispatched by coordinator.
