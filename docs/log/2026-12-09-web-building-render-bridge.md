# Log: Wire `?flags=building` `render-bridge.ts` MessagePort Streaming into Live `BuildingPass` (#1717)

- **Date:** 2026-12-09
- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Issue:** `#1717` (follow-up from `#4092`, auto-discovered cleanly via `#1644` `render-bridge-glob` with zero edits to `apps/web/src/workers/render.ts`)
- **Branch:** `antigravity/feat-web-building-render-bridge`

## What Was Changed

1. **`apps/web/src/building/render-bridge.ts`** — Added zero-`@arcward/core` worker `MessagePort` bridge:
   - Exports `attachBuildingRenderBridge(scope, baseHooks)` matching `#1644` (`render-bridges.ts` `import.meta.glob('../*/render-bridge.ts')`) so the render worker automatically composes `BuildingPass` handoff with zero manual edits to `apps/web/src/workers/render.ts`.
   - Exports `createBuildingRenderSender(port)` and `isBuildingRenderPortMessage`: slices only the `[0, count)` active elements from `BuildingPartInstanceBuffer` into transferable `ArrayBuffer` slices (`ts0`, `s`, `u`, `h`, `yawRad`, `partKindId`, `scaleX`, `scaleY`, `scaleZ`, `enclosed`, `patina`, `seed`) to avoid cloning unused 2,048-slot tail buffers, and posts lightweight `{ type: 'clear', ringKey }` messages when inactive or empty (`count === 0`).
   - Calls `BuildingPass.setReducedMotion(reducedMotion)` and `BuildingPass.setBuildingBatch(batch | null)` across `onPasses`, `onPortMessage`, and `onRing` ring swaps, safely ignoring stale out-of-ring batches and closing replaced ports.

2. **`apps/web/src/flags/building.ts`** — Added `configure(boot)` `MessageChannel` port transfer (`{ __arcwardBuildingRenderPort: true, port }`) into the `'render'` worker (never `'sim'`), passing claimed `port1` into `attachBuildingBridge(app, { renderPort })` and closing unaccepted/disposed ports on teardown.

3. **`apps/web/src/building/boot.ts`** — Added `renderPort` / `onRenderSync` options to `AttachBuildingOptions`, forwarded active shelter snapshots (`recomputeAndPublish`) and `prefers-reduced-motion` state over `renderSender.send(...)`, and cleared + closed the sender cleanly in `stop()`.

4. **`apps/web/src/building/{render-bridge.test,render-bridge.browser.test,boot.test}.ts` & `apps/web/src/flags/building.test.ts`** — Added unit, `measureBudget`, `flags/building.configure()` port-handoff, and Chromium `discoverPasses()` -> `BuildingPass` end-to-end integration tests.

## Verification & Measurements

- `pnpm biome check .` (via `pnpm turbo typecheck lint --affected`): **PASS** (`@arcward/web`, `@arcward/sim`, `@arcward/worldgen`, `0` fixes)
- `pnpm --filter @arcward/web typecheck`: **PASS** (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`)
- `pnpm --filter @arcward/web exec vitest run --project node src/building/ src/flags/building.test.ts`: **PASS (`3/3` files, `13/13` tests)**:
  - `src/flags/building.test.ts`: `4/4` (`47 ms`)
  - `src/building/boot.test.ts`: `7/7` (`631 ms`; `packNow(512) = 0.0042 ms/call`, `computeBuildingAcoustics(512) = 0.0041 ms/call`)
  - `src/building/render-bridge.test.ts`: `2/2` (`532 ms`; `send(64 parts) = 0.0013 ms`, `raw = 0.0081 ms`, `factor = 6.00`, budget `0.15 ms`, Rule-9 CI cap `1.5 ms`)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/building/render-bridge.browser.test.ts`: **PASS (`1/1`, `114 ms` test / `1.60 s` total)** with headless Chromium `mountBuildingPanel`, `Shift+B`, `buildingFlag.configure`, and `discoverPasses()` `BuildingPass`
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm turbo typecheck lint --affected`: **PASS (`6/6`)**
- `pnpm --filter @arcward/web build`: **PASS (`701 ms`)**
