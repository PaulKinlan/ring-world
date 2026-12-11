---
id: collector-sidekick-do
title: "SidekickDO: keep working on the server after you leave"
milestone: sidekick
wave: 20
package: apps/collector
owns:
  - apps/collector/src/sidekick-do/**
depends_on: [contract-sidekick-messages, sim-sidekick-entity]
critical_path: false
size: L
design: [39-ai-sidekicks.md]
---

## Goal

SK5: when the tab closes, a Durable Object per sidekick finishes the jobs already given, with no language model (39 section 7).

All sidekick work stays behind `?flags=sidekick` and must not displace M3.

## Produces

`SidekickDO` (`v1:sidekick:<ownerId>:<n>`): hand-off endpoint taking a snapshot, lease with version (one runner at a time), alarm-driven stepping at a low rate in short CPU slices, caps (time and CPU per day), result op log, take-back endpoint; owner token required on every call.

## Steps

1. Tests with Miniflare: lease rejects stale writers; caps stop work; deterministic replay of the op log matches the client sim.
2. Metrics `sidekick.do.cpu_ms`, `sidekick.do.alarms`, `sidekick.do.active` for the cost audit.
3. wrangler binding change goes in its own small PR if it touches root config.

## Definition of done

Tests pass; a hand-off on `pnpm dev` finishes a flatten job and the client replays it.

## Out of scope

Writing into shared worlds (separate task).

## Notes

Security: owner-only; never exposes place memory; never runs a brain.

Owner checks and owner tokens need the server-issued identity from #4859 (40 section 6). Until it lands, keep the check behind an interface and only run on private `/r/` worlds; do not enable server-run or shared-world sidekicks before #4859 closes.
