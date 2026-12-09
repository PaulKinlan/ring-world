# Session log — fix-web-craft-controller-guards

**Agent:** `[antigravity hydrogen-l-tf-high]` (`worldgen-terrain`)
**Branch:** `antigravity/fix-web-craft-controller-guards` (Refs `#1644, #331`)
**Scope:** `apps/web/src/craft/{bridge,controller,lookahead,craft.test,lookahead.test}.ts` (left `audio.{ts,test.ts}` untouched per `#1848`)

## What changed

- **`apps/web/src/craft/bridge.ts`**
  - Added `isObjectRef` / `isValidCraftTier` guards before `WeakMap` lookups/writes across `registerCraftBridge`, `publishCraftTelemetry`, `readLatestCraftTelemetry`, `clearCraftTelemetry`, `resetCraftRenderState`, `subscribeCraftTelemetry`, and `craftUiApi` so nullish/primitive `app`, malformed `handler`, nullish `telemetry`, or non-function `listener` return safely without throwing.
  - Wrapped `app.render?.send(...)` inside `resetCraftRenderState` in `try/catch` (matching `publishCraftTelemetry`) so torn-down/detached render ports cannot crash controller `stop()` or mid-flight ring switches.
  - Folded `-0` to `+0` in `finiteOr` (`n === 0 ? 0 : n`), normalized non-tier `telemetry.tier` to `'none'` in `toSetCraftStateMessage`, validated tiers / coerced booleans in `craftUiApi`, and made `subscribeCraftTelemetry` unsubscribe idempotent.
- **`apps/web/src/craft/controller.ts`**
  - Guarded `createCraftController(app)` against nullish/primitive `app`, non-function `sim.on`/`onRingChange`/`readCurrentView` members, non-function disposers, and malformed `sim.on('view' | 'craft')` payloads (rejecting missing or invalid `tier`).
  - Added `sendSim` isolating missing or throwing `app.sim.send()` calls on boot reduced-motion sync, live `matchMedia` `'change'`, `setCraftTier`, and `setCraftReducedMotion`.
  - Guarded `mql.removeEventListener` availability and nullish `MediaQueryListEvent` in the reduced-motion listener.
- **`apps/web/src/craft/lookahead.ts`**
  - Guarded `computePredictiveFocusS` against non-object telemetry, invalid `tier` values, and edge float wrapping (`wrapped >= circumferenceM` / `< 0`).
  - Hardened `CraftPrefetchController` (`markResident` & `sync`): validated `ringKey` (`typeof === 'string' && ringKey.length > 0`), `requests` (`Array.isArray`), `TileKey` numeric finiteness/`level >= 0`, `pool.submit` availability/throw/return shape (`id` + `.result.then`), `onComplete` function check, and wrapped stale `pool.cancel` calls inside `sync()` in `try/catch`.
  - Hardened `attachCraftLookaheadRenderBridge` against nullish/invalid `scope`/`target`, nullish `MessageEvent`, throwing `target.setCraftLookaheadTelemetry` / `scope.removeEventListener`, and repeated `detach()` calls.
- **`apps/web/src/craft/craft.test.ts` & `apps/web/src/craft/lookahead.test.ts`**
  - Added unit tests covering all new defensive guards (including `-0` folding, throwing `resetCraftRenderState`, throwing `sim.send`, malformed `sim` payloads, missing `removeEventListener`, throwing `pool.submit`/`pool.cancel` in `sync`, rejected prefetch promises, malformed `TileKey`/requests, and `attachCraftLookaheadRenderBridge` edge cases). Zero `performance.now()` calls.

## Verification

- `pnpm exec biome check apps/web/src/craft/bridge.ts apps/web/src/craft/controller.ts apps/web/src/craft/lookahead.ts apps/web/src/craft/craft.test.ts apps/web/src/craft/lookahead.test.ts`: PASS (`5` files, `0` errors)
- `pnpm --filter @arcward/web exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/web exec vitest run src/craft/craft.test.ts src/craft/lookahead.test.ts`: `2` files (`11/11` tests) PASS
- `pnpm --filter @arcward/web exec vitest run --project node`: `127/127` files (`617/617` tests) PASS
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`)
- `pnpm --filter @arcward/web build`: PASS (`built in 1.22s`)
- `pnpm exec turbo run typecheck lint --affected`: `42/42` tasks PASS
