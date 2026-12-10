# 2026-12-10 — M4 `/w/` Live-Presence & Shared-World Join Hardening (v5)

Tool/model: `[antigravity gemini-4-neon]` (swarm worker `contracts`).

## What changed

Hardened the end-to-end `/w/<ring>/<sector>/<x>,<y>` live-presence join, pose broadcast, Option B strip readout, and DOM teardown flow inside `apps/web/src/live-presence/` (strictly isolated from `apps/web/src/share/`, `packages/ui/`, `apps/collector/`, and `packages/core/`):

1. **Canonical `/w/<ring>/<sector>/<x>,<y>` coordinate preservation (`coexplore.ts`)**
   - Added `extractSafeCoordinateTail(pathname)` preserving up to two safe coordinate segments (`/<sector>` and `/<sector>/<x>,<y>` with unencoded commas, rejecting `..`, `//`, control characters, or >2 trailing segments) across `buildWorldModeToggleUrl`, `buildSharedWorldInviteUrl`, and `isSafeRelativeWorldUrl`.
   - Fixed `buildAgentCliJoinCommand` to use `resolvePresenceOptionBPairCount` so defaulted `oneill-banded-v1` cylinders (omitted `bands`) emit `--ends caps --bands 6 --avoid-windows`.
   - Extended `CoExplorerRosterEntry` and `formatCoExplorerRoster(..., habitatSpec?)` with optional `stripSurface` (`'land-strip' | 'window-strip' | 'open-ring'`) and `onOptionBWindow`.
2. **Immediate standing-still live pose broadcast & resilient socket reconnects (`client.ts`)**
   - Added `forceImmediatePose` triggered on `setVisibility('public')`, writable shard `onOpen` while `'public'`, and `handleWakeup()`, bypassing the idle `Infinity` cadence gate once so a stationary host clicking `Live` or reconnecting after a transient drop immediately transmits a 44-byte binary pose packet.
   - Preserved `visibility: 'public'` across shard disconnect/reconnect backoff and wrapped WebSocket construction in `try/catch` falling back cleanly to `schedulePresenceBackoff()` / `scheduleShardBackoff()` with zero uncaught errors offline or in preview environments.
3. **Option B roster strip annotation & ref-counted style/listener teardown (`boot.ts`)**
   - Passed live `habitatSpec` into `formatCoExplorerRoster` inside `getRoster()`, annotating roster rows with `data-option-b-strip` and compact `· Land` / `· Window` labels on Option B `3L+3W` cylinders.
   - Ref-counted `#aw-live-presence-styles` per `Document` via `WeakMap<Document, { count, el }>` so sibling mount/unmount cycles never strip active styles and clean up cleanly when the final instance stops.
   - Removed `copyInviteBtn` and `copyCliJoinBtn` click listeners cleanly inside `stop()` and re-exported `isSafeRelativeWorldUrl`.
4. **Tests (`live-presence.test.ts`, `live-presence.browser.test.ts`)**
   - Added Node unit coverage for `/w/<ring>/<sector>/<x>,<y>` invite/toggle preservation & traversal rejection, defaulted `oneill-banded-v1` CLI join command, standing-still `setVisibility('public')` immediate 44-byte pose broadcast, synchronous WebSocket constructor throw fallback + shard reconnect immediate re-broadcast, and Option B roster strip classification.
   - Added real Chromium `1440×900` browser test verifying coordinate-preserving invite/solo toggle links, Option B `data-option-b-strip` / `· Land` / `· Window` roster rows, and ref-counted `#aw-live-presence-styles` lifecycle across sibling instances.

## Verification

- `node tools/check/src/cli.ts`: `17/17 PASS`
- `pnpm exec biome check apps/web/src/live-presence/`: `8 files`, `0` issues
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: `0` errors
- `pnpm --filter @arcward/web exec vitest run --project node src/live-presence/live-presence.test.ts src/skeleton/bundle-diet.test.ts`: `2/2` files, `15/15` tests PASS
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/live-presence/live-presence.browser.test.ts`: `1/1` file, `2/2` Chromium `1440×900` tests PASS
- `pnpm --filter @arcward/web build`: `2,119` modules built cleanly
