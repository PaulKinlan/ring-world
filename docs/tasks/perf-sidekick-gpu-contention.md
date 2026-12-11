---
id: perf-sidekick-gpu-contention
title: "Measure frame time while the on-device model thinks"
milestone: sidekick
wave: 21
package: tools/bench
owns:
  - tools/bench/src/sidekick/**
  - docs/perf/sidekick-gpu-contention.md
depends_on: [web-sidekick-brain, render-sidekick-capture]
critical_path: false
size: S
design: [39-ai-sidekicks.md]
---

## Goal

The big unknown in 39 section 8: Gemini Nano and the per-plan picture share the GPU with the renderer.

All sidekick work stays behind `?flags=sidekick` and must not displace M3.

## Produces

Bench page and report: frame time during plans (with picture) on the M1 MacBook and a mid PC per quality tier; recommended defaults (capture size, step-down while thinking).

## Steps

1. Paired runs, as in 08.

## Definition of done

Report committed with numbers and recommendations.

## Out of scope

Changing defaults (follow-up issue if needed).
