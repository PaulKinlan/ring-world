---
id: web-compat-request
title: "When full WebGPU fails, find out whether compatibility mode would work"
milestone: ideas
wave: 27
package: apps/web
owns:
  - apps/web/src/compat-request/**
depends_on: []
critical_path: false
size: S
design: [50-reach-more-machines.md]
---

## Goal

For visitors whose adapter request fails, record whether a compatibility-mode adapter exists and what it is, and say so on the help panel.

Idea W10 (Reach more machines). Flag-only (`?flags=compat-request`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The adapter request path and failure reporting in `packages/render/src/device` and `apps/web/src/gpu-help`; `@arcward/obs`.

## Produces

- `probeCompatibility()`: asks for an adapter with `featureLevel: 'compatibility'` only after the normal request has failed; returns the adapter's description and limits.
- Metric `web.gpu.compat_only` and the adapter description on the existing failure event.
- One more line on the help panel: "Your machine can run a simpler kind of WebGPU. We do not support it yet."

## Steps

1. Tests first with fake adapters: a working normal adapter never triggers the probe; a failed probe changes nothing.
2. Build behind `?flags=compat-request`; then ask on the issue for it to be on by default, since it only runs after a failure.

## Definition of done

Tests pass; the metric arrives in the dev collector.

## Out of scope

Rendering anything in compatibility mode.
