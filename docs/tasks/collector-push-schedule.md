---
id: collector-push-schedule
title: "Store and send timed notifications"
milestone: ideas
wave: 28
package: apps/collector
owns:
  - apps/collector/src/push/**
  - apps/collector/migrations/*push*
depends_on: []
critical_path: false
size: M
design: [46-the-ring-keeps-time.md]
---

## Goal

The server accepts "send this line to this subscription at this time", stores it, sends it on time through Web Push, and enforces the limits.

Idea W6 (The ring keeps time while you are away). Flag-only (`?flags=ring-alerts`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The collector Worker's routing, D1 binding and rate limiting as merged; the security rules in design 40 (issues #4859, #4862).

## Produces

- `POST /push/subscribe`, `POST /push/schedule`, `DELETE /push/schedule/:id`, `DELETE /push/subscription`.
- A D1 table of pending alerts; a scheduled handler that sends what is due and deletes it; expired subscriptions are removed.
- Limits: 6 pending per subscription, 3 sends a day, text at most 120 characters from a fixed set of templates filled with generated names (the server builds the sentence from a template id and names; it does not accept free text).
- The signing public key served at a route; the private key read from a Worker secret.

## Steps

1. Tests first: over-limit requests are refused; a due alert is sent once; free text is refused; deleting a subscription deletes its alerts.
2. Schema and routes, then the scheduled sender.
3. Ask on the issue for the secret to be set through the Cloudflare connector; do not put a key in the repository.

## Definition of done

Tests pass in the Workers test runner; a scheduled alert was received on a real browser against the preview Worker, recorded in the log.

## Out of scope

The client permission flow (`web-ring-alerts`).
