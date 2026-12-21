---
id: render-compat-level
title: "A compatibility quality level under Low, with a cut-down pass list"
milestone: ideas
wave: 28
package: packages/render
owns:
  - packages/render/src/compat-level/**
depends_on: [render-compat-flat-either, render-compat-device-limits, render-compat-depth-copy]
critical_path: false
size: M
design: [50-reach-more-machines.md]
---

## Goal

When only a compatibility adapter exists, the renderer runs a reduced pass list that is
clean under the audit, and draws a picture: terrain, sky, arch, water at its simplest.

Decision `2026-12-20-build-a-compatibility-level`.

## Consumes

`unsupportedPasses`, the device's feature level, the depth copy; the quality presets in
`packages/core/src/quality.ts` (if a new preset value is needed, add it in an additive
`contract` pull request first); the audit harness.

## Produces

- The cut-down pass list as data, starting from the audit's suggested list.
- Selection: a compatibility device always uses this list.
- The audit run over that list in compatibility mode is clean, as a browser test.
- Frame time on the container's compatibility adapter, recorded.

## Steps

1. Tests first: the audit over the list reports zero errors; a core device never selects
   it.
2. Build; take screenshots with the container recipe in `/compat-mode.md` (project memory).

## Definition of done

`pnpm check` passes; screenshots and the frame time are in the log.

## Out of scope

How a visitor reaches it (`web-compat-level-offer`).
