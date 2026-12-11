---
id: web-ring-alerts
title: "Notifications, install prompt and badge for watched places"
milestone: ideas
wave: 28
package: apps/web
owns:
  - apps/web/src/ring-alerts/**
depends_on: [web-upcoming-panel, collector-push-schedule]
critical_path: false
size: M
design: [46-the-ring-keeps-time.md]
---

## Goal

A player who opts in gets the next few upcoming events as notifications when the game is closed, sees a badge on the installed app, and can turn it all off in one tap.

Idea W6 (The ring keeps time while you are away). Flag-only (`?flags=ring-alerts`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The Upcoming list; the push routes; the service worker in `apps/web/src/sw.ts` (add a push handler through its existing extension point, or open a small pull request to its owner if there is none).

## Produces

- The opt-in flow: asked only after the player presses "Notify me" on an event.
- Scheduling the next events on each visit and cancelling stale ones.
- Kinds, quiet hours and "turn all off" in Options.
- Badge set on push, cleared on open.
- The install prompt, offered once after a place is pinned.

## Steps

1. Tests first: no permission prompt without a press; quiet hours move or drop an alert; turning off deletes the subscription on the server.
2. Build; try an end-to-end alert on the preview URL.

## Definition of done

Tests pass; an alert received with the tab closed is recorded in the log.

## Out of scope

Email or any other channel.
