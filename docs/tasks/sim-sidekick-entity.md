---
id: sim-sidekick-entity
title: "Sidekick entity, task queue, follow, go_to and return in the sim worker"
milestone: sidekick
wave: 19
package: packages/sim
owns:
  - packages/sim/src/sidekick/**
depends_on: [contract-sidekick-messages]
critical_path: false
size: L
design: [39-ai-sidekicks.md]
---

## Goal

The sidekick is a real entity in the one sim (39 section 3): a small flying survey drone (SK4) with walk and fly physics reused from player and craft, and a deterministic task queue.

All sidekick work stays behind `?flags=sidekick` and must not displace M3.

## Produces

`sidekick` system registered in the sim worker; handles `sidekickSpawn/Task/Recall`, emits `sidekickState` and `sidekickEvent`; behaviours `follow` (switches to flight when the owner flies, lands when they land, catch-up jump when far behind), `go_to` (existing `stepAutopilot`), `wait`, `return`.

## Steps

1. Tests first, deterministic: same seed and inputs give the same poses; follow keeps distance while the owner walks, flies and fast-travels; recall interrupts any behaviour within one tick.
2. Reject tasks whose `ownerId` is not the sidekick's owner (39 section 9 rule 2).
3. Budget: under 0.2 ms per sidekick per tick; record in the log.

## Definition of done

Tests and budget pass; `?flags=sidekick` can spawn one (via the integration task).

## Out of scope

Terraform and dig (separate task), any language model.

## Notes

Security: owner check is mandatory (39 section 9).

Owner checks and owner tokens need the server-issued identity from #4859 (40 section 6). Until it lands, keep the check behind an interface and only run on private `/r/` worlds; do not enable server-run or shared-world sidekicks before #4859 closes.
