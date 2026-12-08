---
id: bench-phone-report
title: "One link that measures a phone and reports back"
milestone: mobile
wave: 5
package: apps/web
owns:
  - apps/web/src/bench/phone/**
  - tools/logs/src/phone-report.ts
  - tools/logs/src/phone-report.test.ts
depends_on: [bench-harness, obs-client, collector, admin-dashboard]
critical_path: false
size: S
design: [08-performance-and-observability.md, 32-telemetry-privacy.md]
---

## Goal

No agent can hold Paul's phone. Give him one link to open that runs a short scripted walk
on the device, shows the result on screen, and sends it to the collector, so every mobile
task can be judged on a real phone the same way GPU checks are judged on his Mac.

## Consumes

The bench runner page and scenes (`apps/web/src/bench/**`), `followPath`, the obs client and
the deployed collector, `pnpm logs --remote`, `FRAME_INTERVAL_METRIC`.

## Produces

- `/bench/phone` on the deployed site (and `?phone-report=1` on any ring link): a start
  button, then a 30-second scripted path on the first ring (a small ring, decision
  `2026-12-08-first-ring-is-small`): walk, look up at the arch, fly up and back down.
- On screen at the end, large enough to read on a phone: frame interval p50, p95 and worst;
  share of frames over 20 ms; the canvas size and scale used; adapter name and features;
  whether fullscreen, wake lock and orientation lock were granted; a short run id.
- The same as one `bench.phone` obs event with the run id, sent through the normal
  collector path. No device identifiers beyond what the adapter reports.
- `pnpm logs --remote phone-report [run-id]`: prints the latest (or the named) report as a
  table, for agents to paste into a pull request.

## Steps

1. Tests first: the summary maths on recorded samples; the event's shape; the CLI's table
   from a fixture; a browser test that the page runs the path and renders a report with a
   stubbed renderer.
2. The page, the event, the CLI command.
3. Run it in desktop Chrome with device emulation on the preview URL and put the output in
   the log, with the link Paul should open.

## Definition of done

Tests pass; the link works on the preview URL; `pnpm logs --remote phone-report` shows that
run. The pull request states the exact production link for Paul and asks for nothing else.

## Out of scope

Automated phone farms, iOS-specific measurement, GPU pass timings on phones (timestamp
queries are often unavailable there; the report says so when they are).
