---
id: dependency-quickjs-wasm
title: "Add a QuickJS WebAssembly build as a dependency"
milestone: sidekick-build
wave: 58
package: apps/web
owns:
  - apps/web/package.json
  - pnpm-lock.yaml
depends_on: []
critical_path: false
size: S
design: [77-sidekick-building.md, 39-ai-sidekicks.md]
---

## Goal

The layout sandbox needs a JS engine compiled to WebAssembly, because our CSP forbids eval.

All of it stays behind `?flags=sidekick-build` (which needs `sidekick`) and must not displace current milestone work.

## Produces

A pinned QuickJS-in-WebAssembly package meeting the 24-day age rule, lazily importable from a worker.

## Steps

1. Pick the smallest sync variant; record version, age and size in the log.
2. Label the PR `dependencies`; nothing imports it yet.
3. Design 70 note: expected cold start and memory per worker.

## Definition of done

Lockfile updated, check passes.

## Out of scope

The sandbox itself.
