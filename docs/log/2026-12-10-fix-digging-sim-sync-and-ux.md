# 2026-12-10 — Fix Digging Render-Bridge Cutout Sync, SimWorker Collision Sync & Live Aim Reticle UX

**Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
**Branch:** `antigravity/fix-digging-sim-sync-and-ux`

## Problem

Users enabling Terrain Digging saw edit/chunk counters increment with no visible terrain hole, could not physically walk or drop into dug pits, and had no live visual indicator showing whether their crosshair was aimed at diggable ground within reach.

## What Changed

1. **Render-bridge cutout sync & early-chunk race fix (`apps/web/src/digging/render-bridge.ts`):**
   - Added structural duck-typing for `TerrainPass.setDigCutouts(rects: readonly TerrainDigCutoutRect[])` (`takesTerrainCutoutPass`) matching the zero-`@arcward/core` shared contract with `packages/render/src/terrain/pass.ts`.
   - Computes each active edited chunk's horizontal footprint `{ key, origin, spanM: (size - 2 * pad) * voxelSizeM }`, deduplicating vertically stacked chunks in the same `(cs, cu)` column so deep pits do not consume duplicate cutout slots.
   - Pushes active cutout rects once per `syncChunks` batch, replays them on `onPasses`, and clears them (`[]`) on `clear` and ring swap (`onRing`).
   - Fixed a boot-order bug in `onRing` where early `syncChunks` delivered before the initial `onRing(spec)` were wiped because `activeRingKey` transitioned from `null` to `nextKey`.

2. **Live `SimWorker` digging collision sync (`packages/sim/src/worker.ts`, `apps/web/src/flags/digging.ts`, `apps/web/src/digging/boot.ts`):**
   - Added a private `__arcwardDiggingSimPort` `MessagePort` handoff in `apps/web/src/flags/digging.ts` (parallel to `__arcwardDiggingRenderPort`) and a filtered `PortLike` adapter in `packages/sim/src/worker.ts` so `Channel` never logs dev-mode protocol errors on the handoff.
   - `startSimWorker` handles `{ type: 'applyOp' | 'undo' | 'clear' | 'restore', ringKey?, ... }`, queuing early messages until `setRing` completes and applying edits directly onto the live sim `World` (`setWorldDigging(world, true)` + `applyDigOp` / `undoWorldDig`) without disturbing `view.prev` (avoiding false teleports in `player/system.ts`), so `getPlayerGround()` updates immediately and walking players physically drop into carved pits.
   - Wired `createDiggingSimSender` in `apps/web/src/digging/boot.ts` to forward live edits, undo, clear, OPFS restore, and ring swaps to `SimWorker`.

3. **Digging aim reticle, hit flash & first-press crater feel (`apps/web/src/digging/boot.ts`):**
   - Added a subtle, `pointer-events: none` center-screen dig aim reticle (`.aw-digging-reticle`) visible only while the Digging panel is open and hidden across all 5 `.aw-clean` Clean View selectors, with `forced-colors` and `prefers-reduced-motion` support.
   - Polls live `digRaycastView` at ~8 Hz via `subscribeSharedRaf` (paused whenever the panel is closed or tab is hidden) to display live hit status (`Ground 4.8 m · Q to Dig (2.5 m)`, `Bedrock … · Unbreakable foundation`, or `Aim down at ground (< 16 m)`), plus a brief `220 ms` hit-feedback flash (`data-flash="true"`) whenever an edit lands.
   - Set interactive web defaults to `radiusM = 2.5 m`, `strength = 1.0` (`DEFAULT_WEB_DIG_RADIUS_M`, `DEFAULT_WEB_DIG_STRENGTH`) so the very first press of `Q` / `Apply (Q)` carves an unmistakable ~5 m wide, ~2.5 m deep crater.

## Verification

- `packages/sim/src/worker.test.ts`: 16/16 PASS — verified live 60 Hz sim ticks physically drop a walking player into a pit carved over `__arcwardDiggingSimPort`, plus `undo`, `clear`, `restore`, mismatched `ringKey` ignore, and zero `[transport]` errors.
- `apps/web/src/digging/render-bridge.test.ts`: 5/5 PASS — verified `TerrainPass.setDigCutouts` forwarding, early-chunk preservation across initial `onRing`, vertical column deduplication, and `clear`/`onRing` reset (`syncChunks(4x 18^3) = 0.0102 ms`).
- `apps/web/src/digging/boot.test.ts`: 6/6 PASS — verified dual sim+render port transfer in `flags/digging.ts`, `applyOp`/`undo`/`clear`/`restore` over `simPort`, default `2.5 m` / `1.0` brush, and reticle state/flash (`digAtView + fillPaddedChunk = 0.094 ms`).
- `apps/web/src/digging/digging.browser.test.ts`: 1/1 PASS (`91 ms` in real Chromium) — verified 0-px overlap at `1440×900` and `390×844`, Clean View hiding, live ground-hit vs sky-miss reticle label, and full teardown on `stop()`.
- Note for bare `/` Tool Dock (`apps/web/src/skeleton/wire.ts`, `bare-launchers.ts`, outside this PR's ownership): bare `/` already opens `__arcwardDiggingRenderPort` (so visual craters + aim reticle work immediately on bare `/`); a small follow-up adding `openSimPort('__arcwardDiggingSimPort')` to `wire.ts` + `bare-launchers.ts` will enable `SimWorker` pit collision for bare `/` Tool Dock launches too.
