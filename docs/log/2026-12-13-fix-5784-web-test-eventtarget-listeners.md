# 2026-12-13 — Eliminate `MaxListenersExceededWarning` in `composeRenderWorkerBridges` (`#5784`)

Author: `[antigravity gemini-4-hydrogen]`
Issue: `#5784`

## Root cause

Running `@arcward/web` Node tests (`vitest run --project node --maxWorkers=1` under `NODE_OPTIONS=--trace-warnings`) logged:

`MaxListenersExceededWarning: Possible EventTarget memory leak detected. 11 message listeners added to EventTarget. MaxListeners is 10.`
at `attachCraftBoostGatesRenderBridge` -> `composeRenderWorkerBridges` (`apps/web/src/workers/render-bridges.ts`) <- `apps/web/src/weather-terminator/render-bridge.test.ts:66`.

`composeRenderWorkerBridges(scope, baseHooks, modules)` iterated over all ~45 auto-discovered `../*/render-bridge.ts` modules and passed the caller's `scope` directly into every `attach*RenderBridge(scope, hooks)`, registering ~45 separate `'message'` listeners on a single `EventTarget` (exceeding Node's default 10-listener limit on the 11th bridge). Meanwhile, `composeLazyRenderWorkerBridges` (`render-bridges-lazy.ts`) already multiplexed listeners behind a single scope dispatcher.

## What changed

- `apps/web/src/workers/render-bridges.ts`: Added `createMultiplexedMessageScope(scope)` inside `composeRenderWorkerBridges` so all attached bridges share one `'message'` dispatcher on `scope` (supporting function and `{ handleEvent }` listeners, `{ once: true }`, duplicate registration deduplication, and per-listener error isolation).
- `apps/web/src/workers/render-bridges.test.ts`: Updated the listener-count assertion in `composeRenderWorkerBridges` to verify single-dispatcher attachment (`toHaveLength(1)`) and added a regression test using `new EventTarget()` + `process.on('warning', ...)` verifying zero `MaxListenersExceededWarning` emissions plus `{ once: true }`, `{ handleEvent }`, and error-isolated dispatch.

## Verification

- Verified zero `MaxListenersExceededWarning` emissions across `@arcward/web` Node tests under `NODE_OPTIONS=--trace-warnings` (`--project node --maxWorkers=1`).
- Pending `env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` and browser verification on `[chromium-slot]`.
