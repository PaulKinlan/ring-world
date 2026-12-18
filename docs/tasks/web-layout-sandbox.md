---
id: web-layout-sandbox
title: "Run layout scripts in a QuickJS WebAssembly worker"
milestone: sidekick-build
wave: 59
package: apps/web
owns:
  - apps/web/src/sidekick/sandbox/**
depends_on: [contract-sidekick-build, dependency-quickjs-wasm]
critical_path: false
size: M
design: [77-sidekick-building.md, 39-ai-sidekicks.md]
---

## Goal

Repetitive layouts are computed by code, not guessed by the model, safely (design 77 §6).

All of it stays behind `?flags=sidekick-build` (which needs `sidekick`) and must not displace current milestone work.

## Produces

A worker created per script and terminated after; frozen site input; limits 24 KB source, 1.5 s, 32 MB, 512 parts; output is a blueprint passed to the validator.

## Steps

1. Tests: infinite loop, huge allocation, prototype tricks, globals probing, oversized output all fail cleanly.
2. Never loaded on the default page; record cold start and run time.
3. No network, timers or DOM inside the sandbox.

## Definition of done

A sample village layout script produces a valid blueprint.

## Out of scope

Writing the scripts (brains).
