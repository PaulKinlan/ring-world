# 2026-12-09 — `#1101` PR 3/3: Render-Worker Craft Look-Ahead Bridge & WorldgenLink Predictive Focus Wiring

- **Tool / model:** `[antigravity gemini-flash-next]` (`@render-post`)
- **Issue:** `#1101` (`Closes #1101`, `Refs #331`) — PR 3/3 (completes `#1101` alongside PR 1/3 `#1186` and PR 2/3 `#1226`; wires `apps/web/src/craft/lookahead.ts` cleanly into `apps/web/src/integration/worldgen-link.ts` and `apps/web/src/workers/render.ts` strictly behind `?flags=craft`, OFF by default).
- **Branch:** `antigravity/feat-1101-craft-lod-lookahead-p3`

## What changed

1. `apps/web/src/craft/lookahead.ts`
   - Added `attachCraftLookaheadRenderBridge(scope, target)` matching the zero-overhead bridge pattern used by `overview-plants` and `world-markings`: listens for `setCraftState` telemetry protocol messages (`MainToRender`) and resets craft telemetry on `setRing`.
2. `apps/web/src/integration/worldgen-link.ts`
   - Tracks `craftEnabled` (`?flags=craft` via `init.flags.includes(CRAFT_FLAG)` or `opts.craftLookahead`), `craftTelemetry`, and lazy `CraftPrefetchController`.
   - Routes `syncWaterfallsFocus()` and `startInland()` focus coordinates through `computePredictiveFocusS(...)` so high-speed flight (`>= 25 m/s`) streams ahead along the velocity vector (wrapping cleanly across `s = 0`), while preserving exact unshifted `getFocusS()` when `?flags=craft` is off, unmounted, or below cruise speed.
   - Exposes `setCraftLookaheadTelemetry(telemetry)` and `syncCraftPrefetch(requests)`, deduplicates resident tiles reported through `pool.submit` `genTile` completions, routes prefetched wet tiles into `WaterPass.upsertTile`, and cancels pending craft prefetch jobs immediately on dismount (`tier: 'none'`), flag disable, or `setRing`.
3. `apps/web/src/workers/render.ts`
   - Attaches `attachCraftLookaheadRenderBridge(scope, worldgenHooks)` inside the render worker alongside `attachOverviewPlantsRenderBridge` and `attachWorldMarkingsRenderBridge`.
4. `apps/web/src/integration/worldgen-link.test.ts`
   - Added integration test verifying: (a) `?flags=craft` off leaves `craftLookaheadEnabled === false`, `waterfallsFocusCol` unshifted, and `syncCraftPrefetch` inert (`0` submissions); (b) `?flags=craft` on with `attachCraftLookaheadRenderBridge` shifts `waterfalls` focus ahead at `800 m/s`, deduplicates completed tiles, forwards wet prefetched tiles to `WaterPass`, and cancels pending prefetch jobs on `setRing`.

## Verification

- `pnpm exec biome check apps/web/src/craft/lookahead.ts apps/web/src/workers/render.ts apps/web/src/integration/worldgen-link.ts apps/web/src/integration/worldgen-link.test.ts` — PASS (`0` errors/warnings)
- `node tools/check/src/cli.ts` — PASS
- `pnpm --filter @arcward/web typecheck` — PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/integration/worldgen-link.test.ts src/craft/lookahead.test.ts` — PASS (`2/2` files, `28/28` tests, `0` raw `performance.now()`)
- `pnpm --filter @arcward/web build` — PASS (`457 ms`)
