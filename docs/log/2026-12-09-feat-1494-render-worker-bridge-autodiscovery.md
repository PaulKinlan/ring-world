# `#1494`: Eliminate Remaining Manual Render-Worker Bridges in `apps/web/src/workers/render.ts`

- **Date:** 2026-12-09
- **Agent:** `worldgen-terrain` (`[antigravity hydrogen-l-tf-high]`)
- **Branch:** `antigravity/feat-1494-render-worker-bridge-autodiscovery`
- **Base Commit:** `930834f8655cf827c5b1234917df5eedf45349cc` (`origin/main`)
- **Scope (`Refs #1494`):**
  - `apps/web/src/workers/render.ts`
  - `apps/web/src/workers/render-bridges.ts`
  - `apps/web/src/workers/render-bridges.test.ts`
  - `apps/web/src/craft/render-bridge.ts`
  - `apps/web/src/overview-plants/render-bridge.ts`
  - `docs/log/2026-12-09-feat-1494-render-worker-bridge-autodiscovery.md`

## What Changed

`apps/web/src/workers/render-bridges.ts` already discovered `../*/render-bridge.ts` modules via `import.meta.glob('../*/render-bridge.ts', { eager: true })`, leaving two worldgen-linked bridges (`attachCraftLookaheadRenderBridge` from `../craft/lookahead.ts` and `attachOverviewPlantsRenderBridge` from `../overview-plants/tinter.ts`) manually imported and called in `apps/web/src/workers/render.ts`.

1. **Preserve `rootHooks` across bridge composition (`apps/web/src/workers/render-bridges.ts`):**
   - Updated `RenderWorkerBridgeAttach` and `composeRenderWorkerBridges(scope, baseHooks, modules)` to pass `rootHooks` (the original `baseHooks` / `worldgenHooks` object, avoiding spreading getter properties) as the optional third argument `attach(scope, hooks, rootHooks)` so downstream auto-discovered adapters targeting `worldgenHooks` methods still receive them cleanly even when alphabetically earlier bridges (e.g., `caves-lighting`) return a new hook wrapper without spreading `...baseHooks`.
2. **Auto-discovered worldgen-linked adapters (`apps/web/src/craft/render-bridge.ts`, `apps/web/src/overview-plants/render-bridge.ts`):**
   - Added `attachRenderBridge` in both feature folders, forwarding `setCraftLookaheadTelemetry` to `attachCraftLookaheadRenderBridge` and `setOverviewPlantsEnabled` to `attachOverviewPlantsRenderBridge` (falling back safely to no-ops when `baseHooks`/`rootHooks` lack those methods), while keeping the existing exports in `craft/lookahead.ts` and `overview-plants/tinter.ts` intact for existing unit and integration tests.
3. **Clean worker entry (`apps/web/src/workers/render.ts`):**
   - Removed both remaining manual bridge imports and calls (`attachCraftLookaheadRenderBridge`, `attachOverviewPlantsRenderBridge`); `workers/render.ts` now relies solely on `composeRenderWorkerBridges(scope, worldgenHooks)`.
4. **Regression Tests (`apps/web/src/workers/render-bridges.test.ts`):**
   - Verified `collectRenderWorkerBridgeAttachers()` discovers both new adapters, confirmed inert behavior when target methods are absent, and verified full `composeRenderWorkerBridges(scope, worldgenHooks)` message delivery (`setRing` -> `setCraftLookaheadTelemetry(null)`, `{ __arcwardOverviewPlants: true, enabled: true }` -> `setOverviewPlantsEnabled(true)`) even with `caves-lighting/render-bridge.ts` preceding them alphabetically.

## Verification

Post-log checks run on `antigravity/feat-1494-render-worker-bridge-autodiscovery`:
- `pnpm exec biome check --vcs-enabled=false` on the `5` `.ts` files (`0` errors).
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit` (`0` errors).
- Targeted `@arcward/web` node Vitest (`src/workers/render-bridges.test.ts`, `src/craft/lookahead.test.ts`, `src/overview-plants/tinter.test.ts`, `src/integration/worldgen-link.test.ts`, `dev/serve.test.ts`).
- Full `@arcward/web` node Vitest (`vitest run --project node --reporter=dot`).
- `node --experimental-strip-types tools/check/src/cli.ts`, `pnpm --filter @arcward/tool-check test`, and `pnpm --filter @arcward/web run build`.
