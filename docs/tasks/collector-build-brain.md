---
id: collector-build-brain
title: "Hosted build brain with a daily cap"
milestone: sidekick-build
wave: 59
package: apps/collector
owns:
  - apps/collector/src/build-brain/**
depends_on: [contract-sidekick-build]
critical_path: false
size: L
design: [77-sidekick-building.md, 39-ai-sidekicks.md]
---

## Goal

Strong builds and layout scripts need a strong model (design 77 §5). Waits for card WC2 = (b).

All of it stays behind `?flags=sidekick-build` (which needs `sidekick`) and must not displace current milestone work.

## Produces

`POST /_/sidekick/build` streaming NDJSON steps; `POST /_/sidekick/build/warm`; per-player daily count and cost cap in D1; prompt caching for the fixed part; usage returned per job.

## Steps

1. Do not start until decision `2026-12-17-which-brain-builds` is accepted with (b).
2. Input is only the owner's command, the allow-listed card and solo captures.
3. No prompt storage beyond standard logs; tests for cap and owner checks.

## Definition of done

Streams a valid plan for a sample request; cap enforced.

## Out of scope

UI.
