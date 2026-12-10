---
id: contract-spin-gravity
title: "Core contract for live spin gravity: spin helpers and the setSpin message"
milestone: M6
wave: 6
package: packages/core
owns:
  - packages/core/src/spin.ts
  - packages/core/src/spin.test.ts
  - packages/core/src/messages.ts   # additive setSpin message and optional view fields only
  - packages/core/src/index.ts      # additive export only
depends_on: [core-contracts]
critical_path: false
size: S
design: [01-physics-and-scale.md, 36-oneill-cylinders.md]
---

## Goal

The shared types the `spin-gravity` task builds on, so that sim, render and UI work can meet at one contract. Written by the planning thread on 2026-12-10 because `spin-gravity` (pull request 4259) named this task in `depends_on` before the file existed, which failed the repo checks on `main`. The contract itself is in pull request 4388.

## Consumes

`RingSpec` (`spinMps`, `gravityG`, radius) and the worker message unions from `@arcward/core`.

## Produces

- `spin.ts`: pure helpers for a spin state and its derived frame (spin rate, simulated gravity in g, a zero-spin test). No state, no I/O, deterministic.
- A `setSpin` message to the render and sim workers.
- Optional `spinMps`, `gravityG` and `effectiveG` on the sim `view` message.

## Steps

1. Tests first: with spin at the spec value the derived gravity equals `RingSpec.gravityG`; zero spin gives zero simulated gravity; values survive `structuredClone`; non-finite input is rejected or clamped.
2. Add `spin.ts`, the message and the optional fields, and the export.
3. Whole-workspace `pnpm check`.

## Definition of done

- Strictly additive: nothing renamed or removed, every new field optional, and with no `setSpin` sent the game behaves exactly as today.
- Whole-workspace typecheck, lint and tests pass. Reviewed by the planning thread before merge, as for every `packages/core` change.

## Out of scope

Applying the rotating frame in the sim, picker controls and the `?flags=spin-gravity` flag (all in `spin-gravity`). Anything that changes the default game: spin gravity stays behind its flag until Paul chooses it.
