---
id: collector-region-change-push
title: "Tell nearby players the moment shared state changes in their region"
milestone: M4
wave: 46
package: apps/collector
owns:
  - apps/collector/src/presence-do/region-shard-do.ts
  - apps/collector/src/presence-do/codec.ts
  - apps/collector/src/presence-do/types.ts
  - apps/collector/src/lib/region-notify.ts        # new
  - apps/collector/src/routes/world.ts             # the notify call after a commit only
  - apps/collector/src/routes/shared-edits.ts      # the notify call after a commit only (after collector-world-key-canonical merges)
  - apps/collector/src/routes/echo-stones.ts       # the notify call after a commit only
depends_on: []
critical_path: true
size: M
design: [22-multiplayer.md]
---

## Goal

Gap G3 (server half). When an op, edit or echo stone commits for region `(rs, ru)`, the
region's `RegionShardDO` sends its subscribers one small JSON notice
`{ "type": "region_changed", "rs": n, "ru": n, "stores": ["ops"|"edits"|"echo"], "seq": n }`.
Clients then fetch only what changed instead of polling every 10-15 s.

## Steps

1. Tests first (worker tests): a committed op/edit/echo stone produces exactly one notice on
   every socket subscribed to that shard and none on other shards; a failed or rate-limited
   write produces none; notices are coalesced to at most 4 per second per shard; `hideAgents`
   viewers do not get notices for agent-only changes.
2. `lib/region-notify.ts`: `notifyRegionChanged(env, ringKey, rs, ru, store, seq)` calls the
   DO via `fetch` on an internal path, using `ctx.waitUntil` so the write's response is not
   delayed. Missing binding = no-op.
3. The DO broadcasts with the Hibernation API (no timers kept alive while idle).

## Definition of done

Tests pass; `pnpm check` passes; write p50 latency unchanged within 2 ms in the worker bench;
the notice reaches a second socket in under 300 ms on a preview.
