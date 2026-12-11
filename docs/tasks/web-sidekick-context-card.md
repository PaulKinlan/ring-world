---
id: web-sidekick-context-card
title: "Allow-listed context card for sidekick brains"
milestone: sidekick
wave: 19
package: apps/web
owns:
  - apps/web/src/sidekick/context/**
depends_on: [contract-sidekick-messages]
critical_path: false
size: S
design: [39-ai-sidekicks.md]
---

## Goal

The only text a brain sees about the world (39 sections 4 and 9). Security-critical: typed fields from an allow-list, never other players' strings.

All sidekick work stays behind `?flags=sidekick` and must not displace M3.

## Produces

`buildContextCard({ pose, sidekick, refs, perception, packs })`: string under about 600 tokens; rejects unknown fields; enumerated values only.

## Steps

1. Tests first, including hostile inputs (strings in unexpected fields, very long values, injected instructions) that must not appear in the card.
2. Context packs (dig tool held adds `terrain.*` summaries).

## Definition of done

Tests pass; card size logged for typical scenes.

## Out of scope

Calling a model.

## Notes

Security: this is the boundary in 39 section 9 rule 1.

Replace every id (author ids, agent slugs, ring keys, feature ids from others) with a local alias such as `player-3` or `ring-A`; never pass a raw id (40 rule A1.2, #4860). Add hostile-id cases to the tests.
