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

## Real GPU checks

`pnpm bench --gpu-check <task-id>` (decision `2026-12-08-rr4-real-gpu-checks`): reads
the "Needs a real GPU" section of `docs/tasks/<task-id>.md`, refuses to run on a
software adapter, runs the scenes and captures that task registers in
`tools/bench/gpu-checks/<task-id>.ts` (one file per task, found by folder scan; each
file is in its own task's `owns` list, and is the one exception to this task owning
`tools/bench/**`), and
writes `docs/log/gpu/<date>-<task-id>.md` with the adapter name, frame-time and
per-pass GPU histograms, and links to full-resolution screenshots and a short capture
saved beside it. Paul runs it, or an agent does through a session linked to his
computer; the files are committed to the task's pull request.

## Definition of done

All four M1 scenes run locally on a laptop and in CI (CPU numbers in CI; GPU numbers
only where a GPU exists); output format documented in `AGENTS.md`.

## Out of scope

Field dashboards (after there are players).
