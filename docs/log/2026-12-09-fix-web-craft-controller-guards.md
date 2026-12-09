# Session log — fix-web-craft-controller-guards

**Agent:** `[antigravity hydrogen-l-tf-high]` (`worldgen-terrain`)
**Branch:** `antigravity/fix-web-craft-controller-guards` (Refs `#1644, #331`)
**Scope:** `apps/web/src/craft/{bridge,controller,craft.test}.ts` (omitted `lookahead.{ts,test.ts}` per `#2245` and `audio.{ts,test.ts}` per `#1848`)

## What changed

- **`apps/web/src/craft/bridge.ts`**
  - Added `isObjectRef` / `isValidCraftTier` guards before `WeakMap` lookups/writes across `registerCraftBridge`, `publishCraftTelemetry`, `readLatestCraftTelemetry`, `clearCraftTelemetry`, `resetCraftRenderState`, `subscribeCraftTelemetry`, and `craftUiApi` so nullish/primitive `app`, malformed `handler`, nullish `telemetry`, or non-function `listener` return safely without throwing.
  - Wrapped `app.render?.send(...)` inside `resetCraftRenderState` in `try/catch` (matching `publishCraftTelemetry`) so torn-down/detached render ports cannot crash controller `stop()` or mid-flight ring switches.
  - Folded `-0` to `+0` in `finiteOr` (`n === 0 ? 0 : n`), normalized non-tier `telemetry.tier` to `'none'` in `toSetCraftStateMessage`, validated tiers / coerced booleans in `craftUiApi`, and made `subscribeCraftTelemetry` unsubscribe idempotent.
- **`apps/web/src/craft/controller.ts`**
  - Guarded `createCraftController(app)` against nullish/primitive `app`, non-function `sim.on`/`onRingChange`/`readCurrentView` members, non-function disposers, and malformed `sim.on('view' | 'craft')` payloads (rejecting missing or invalid `tier`).
  - Added `sendSim` isolating missing or throwing `app.sim.send()` calls on boot reduced-motion sync, live `matchMedia` `'change'`, `setCraftTier`, and `setCraftReducedMotion`.
  - Guarded `mql.removeEventListener` availability and nullish `MediaQueryListEvent` in the reduced-motion listener.
- **`apps/web/src/craft/craft.test.ts`**
  - Added unit tests covering all new defensive guards (including `-0` folding, throwing `resetCraftRenderState`, throwing `sim.send`, malformed `sim` payloads, missing `removeEventListener`, double unsubscribe, and post-stop no-ops). Zero `performance.now()` calls.

## Verification

- `pnpm exec biome check apps/web/src/craft/bridge.ts apps/web/src/craft/controller.ts apps/web/src/craft/craft.test.ts`: PASS (`3` files, `0` errors)
- `pnpm --filter @arcward/web exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/web exec vitest run src/craft/craft.test.ts`: `1/1` file (`6/6` tests) PASS
- `pnpm --filter @arcward/web exec vitest run --project node`: `127/127` files (`618/618` tests) PASS
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`)
- `pnpm --filter @arcward/web build`: PASS (`built in 676ms`)
- `pnpm exec turbo run typecheck lint --affected`: `42/42` tasks PASS
