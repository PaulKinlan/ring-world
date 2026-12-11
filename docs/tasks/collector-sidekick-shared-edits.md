---
id: collector-sidekick-shared-edits
title: "Server-run sidekicks writing to shared worlds"
milestone: sidekick
wave: 21
package: apps/collector
owns:
  - apps/collector/src/sidekick-do/shared/**
depends_on: [collector-sidekick-do]
critical_path: false
size: M
design: [39-ai-sidekicks.md]
---

## Goal

On `/w/` a server-run sidekick's ops go through the `RegionShardDO` as an agent author, validated like any agent edit (39 section 7, 37 section 4).

All sidekick work stays behind `?flags=sidekick` and must not displace M3.

## Produces

SidekickDO to RegionShardDO path via the headless agent bridge; agent rate limits and rollback by author apply.

## Steps

1. Tests: refused ops (protected zone, rate limit) stop the job with a reason; other clients see the edits.

## Definition of done

Tests pass.

## Out of scope

Anything on `/r/`.

## Notes

Owner checks and owner tokens need the server-issued identity from #4859 (40 section 6). Until it lands, keep the check behind an interface and only run on private `/r/` worlds; do not enable server-run or shared-world sidekicks before #4859 closes.
