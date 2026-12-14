---
id: web-shared-world-live-refresh
title: "Shared builds, digs and markings appear for others within a second"
milestone: M4
wave: 46
package: apps/web
owns:
  - apps/web/src/shared-world/client.ts
  - apps/web/src/shared-edits/client.ts
  - apps/web/src/echo-stones/remote.ts      # refresh trigger only (after web-shared-viewer-identity merges)
  - apps/web/src/live-presence/net-protocol.ts
  - apps/web/src/live-presence/client.ts              # shard notices and link state only
  - apps/web/src/live-presence/net-worker-runtime.ts  # forward notices and link state to the page only
  - apps/web/src/shared-world/region-refresh.ts       # new
  - apps/web/src/shared-world/region-refresh.test.ts  # new
depends_on: [collector-region-change-push]
critical_path: true
size: M
design: [22-multiplayer.md]
---

## Goal

Gap G3 (client half). On a `region_changed` notice from the shard socket, fetch the named
stores for that region with `since=<last seq>`. Keep a slow fallback poll (60 s) for when the
socket is down. One shared refresher replaces three independent timers.

## Steps

1. Tests first: a notice triggers one fetch per named store; repeated notices inside 250 ms
   coalesce; with the socket closed the fallback poll runs at 60 s; `/r/` makes zero requests.
2. Deliver `region_changed` and shard link state to the page in both direct and worker modes.
   Reuse the existing shard socket and worker bridge; no new sockets or global monkeypatches.
3. `region-refresh.ts` owns the timers and `since` cursors for the active region and its
   (up to 3) read-only neighbours; the three clients register fetchers with it.

## Definition of done

Tests pass; `pnpm check` passes; on a preview, an edit by player A shows for player B in under
1 s (record the timing); requests per idle minute per player drop from ~14 to ~1.
