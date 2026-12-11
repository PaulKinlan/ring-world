---
id: web-seed-carrying
title: "Seed pouch, planting prompt and grove notes"
milestone: ideas
wave: 28
package: apps/web
owns:
  - apps/web/src/seed-carrying/**
depends_on: [sim-seed-carrying, render-planted-groves-arch]
critical_path: false
size: S
design: [56-seed-carrying.md]
---

## Goal

With `?flags=seed-carrying`, the player sees gather and plant prompts, a seed pouch, and a list of their groves with how each is doing.

Idea G6 (Seed carrying). Flag-only (`?flags=seed-carrying`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The seed messages; the field guide and journal.

## Produces

- Prompts, pouch and grove list.
- Flag file `apps/web/src/flags/web-seed-carrying.ts` registering `seed-carrying`.

## Steps

1. Tests first: prompts appear only with a valid target.
2. Build and check on the preview URL, using the time controls to age a grove.

## Definition of done

Tests pass; screenshots of gathering, planting and a grown grove are in the log.

## Out of scope

Shared plantings (a follow-up task with M4).
