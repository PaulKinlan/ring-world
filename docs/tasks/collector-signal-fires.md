---
id: collector-signal-fires
title: "Shared fires: everyone on the ring sees them"
milestone: ideas
wave: 29
package: apps/collector
owns:
  - apps/collector/src/signal-fires/**
  - apps/collector/migrations/*signal_fires*
depends_on: [sim-signal-fires]
critical_path: false
size: M
design: [52-signal-fires-on-the-arch.md]
---

## Goal

Fires lit in a ring's public world are stored on the server and served to everyone on that ring as one compact list.

Idea G2 (Signal fires on the arch). Flag-only (`?flags=signal-fires`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

Server-issued identity (#4859), rate limits (#4862), the shared edits routes and the M4 region design (22).

## Produces

- `POST /r/:ring/fires` (position only), `POST /r/:ring/fires/:id/feed`, `GET /r/:ring/fires` (alight only, cacheable for 60 s).
- Limits enforced on the server; expired fires removed by a scheduled job.
- The client merge: shared fires feed `SignalFiresPass` next to local ones.

## Steps

1. Tests first: a fire with any extra field is refused; limits per identity hold; the list never includes a player id.
2. Build; estimate size for 10,000 fires.

## Definition of done

Tests pass in the Workers runner; two browsers on the preview see each other's fires, recorded in the log.

## Out of scope

Messages attached to fires. There are none, on purpose.
