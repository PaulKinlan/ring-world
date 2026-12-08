---
id: bench-harness
title: "Benchmark scenes and runner"
milestone: M1
wave: 3
package: tools/bench
owns:
  - tools/bench/**
  - apps/web/src/bench/**
  - .github/workflows/nightly.yml
depends_on: [app-shell, obs-client, sim-core]
critical_path: false
size: M
design: [08-performance-and-observability.md]
---

## Goal

The same benchmark scenes locally, in CI and when comparing builds (08), so every
performance claim has a number.

## Produces

- `tools/bench/scenes/*.ts`, one per scene (plan section 13): address, quality, camera
  path as keyframes in ring coordinates, duration.
- `apps/web/src/bench/`: `?bench=<scene>` makes the sim follow the path (through a sim
  message, not by editing sim internals) and the hub collect histograms to a result.
- `pnpm bench [scene] [--compare main]`: Playwright Chromium, prints p50/p95/p99 per
  thread and per pass, writes JSON (not committed), compares with a saved baseline.
- `nightly.yml`: runs all scenes on `main`, opens an issue on regression over 10%.

## Definition of done

All four M1 scenes run locally on a laptop and in CI (CPU numbers in CI; GPU numbers
only where a GPU exists); output format documented in `AGENTS.md`.

## Out of scope

Field dashboards (after there are players).
