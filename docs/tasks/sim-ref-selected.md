---
id: sim-ref-selected
title: "The @selected bound reference"
milestone: sidekick-build
wave: 58
package: packages/sim
owns:
  - packages/sim/src/sidekick-refs/selected.ts
  - packages/sim/src/sidekick-refs/selected.test.ts
depends_on: [contract-sidekick-build]
critical_path: false
size: S
design: [77-sidekick-building.md, 39-ai-sidekicks.md]
---

## Goal

"Make this taller" needs to know what "this" is.

All of it stays behind `?flags=sidekick-build` (which needs `sidekick`) and must not displace current milestone work.

## Produces

`@selected` resolves to the build instance the owner last selected, or the build under the reticle, with bounds and part count; empty when nothing fits.

## Steps

1. Selection is the owner's own; another player's build resolves but `build.modify` on it is refused later.
2. Tests for selection, reticle fallback, nothing selected.

## Definition of done

Resolver returns `@selected` on the context card.

## Out of scope

The select key UI (web integration).
