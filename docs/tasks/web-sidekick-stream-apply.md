---
id: web-sidekick-stream-apply
title: "Apply plan steps as they arrive"
milestone: sidekick-build
wave: 59
package: apps/web
owns:
  - apps/web/src/sidekick/stream/**
depends_on: [web-sidekick-jobs]
critical_path: false
size: S
design: [77-sidekick-building.md, 39-ai-sidekicks.md]
---

## Goal

First change shows long before the whole plan arrives (design 77 §2).

All of it stays behind `?flags=sidekick-build` (which needs `sidekick`) and must not displace current milestone work.

## Produces

NDJSON step reader, per-step validation, apply on arrival, skip-and-count bad steps, metrics `sidekick.job.first_reply_ms`, `first_change_ms`, `ms`, `steps`, `skipped`.

## Steps

1. Tests with a fake stream: partial lines, bad JSON, bad steps, abort.

## Definition of done

Jobs update live from a stream.

## Out of scope

The hosted brain route.
