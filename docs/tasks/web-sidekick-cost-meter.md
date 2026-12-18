---
id: web-sidekick-cost-meter
title: "Show what hosted build jobs cost"
milestone: sidekick-build
wave: 60
package: apps/web
owns:
  - apps/web/src/sidekick/cost/**
depends_on: [collector-build-brain, web-sidekick-jobs]
critical_path: false
size: S
design: [77-sidekick-building.md, 39-ai-sidekicks.md]
---

## Goal

When a hosted brain is used, the player sees cost per job and today's spend against the cap.

All of it stays behind `?flags=sidekick-build` (which needs `sidekick`) and must not displace current milestone work.

## Produces

Per-job tokens and cost on the card; a small spend line in the panel; warm call when the wish box opens.

## Steps

1. Hidden when only on-device brains ran.

## Definition of done

Meter shows real usage from the route.

## Out of scope

Billing.
