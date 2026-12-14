---
id: spin-gravity
title: "Live spin gravity: rotating-frame simulation and spin controls"
milestone: M6
wave: 6
package: packages/sim
owns:
  - packages/sim/src/**
  - packages/ui/src/panels/ring-picker/**
  - apps/web/src/flags/spin-gravity.ts
  - README.md # generated spin-gravity flag row only
depends_on: [contract-spin-gravity]
critical_path: false
size: L
design: [01-physics-and-scale.md, 36-oneill-cylinders.md]
---

## Goal

Make a world's spin a live quantity. Today `spinMps` and `gravityG` are fixed by the ring spec. This task simulates the rotating frame (centrifugal and Coriolis terms for the player, craft and transit) from a spin state that can change, and adds a spin rate and simulated gravity control to the ring picker. It works on open rings and on the closed cylinders from section 36, and with spin at its spec value the result is identical to today's.

## Consumes

- `contract-spin-gravity`: the additive `@arcward/core` spin contract (a spin state and a derived frame: spin rate, simulated gravity in g, a zero-spin test). Opened as its own `contract` pull request, since `packages/core` changes never ride with feature work.
- `RingSpec.ends`, `bands`, `generator` from the accepted first version of the O'Neill cylinders (decision `2026-12-09-oneill-cylinder-first-version`).

## Produces

- A `world.spin` state in `@arcward/sim` read by player, craft and transit code, with the spin frame applied to velocity and acceleration.
- Ring picker controls for spin rate and simulated gravity, behind `?flags=spin-gravity`.

## Steps

1. Write the contract pull request first (additive: a new optional field, nothing renamed).
2. Tests first: with spin at the spec value every existing sim test passes unchanged; at zero spin there is no centrifugal term; Coriolis deflection of a thrown object matches `2 * omega * v` within tolerance.
3. Apply the frame in `@arcward/sim`; keep the WASM `try/catch` and finiteness guards the existing kernels have.
4. Add the picker controls and the flag. Run `pnpm --filter @arcward/web flags:doc` and commit only the generated `spin-gravity` row in `README.md` alongside the flag.

## Definition of done

- `pnpm check` passes; the spin tests above pass; sim frame budgets in 08 hold with spin at its spec value (record the numbers).
- Switched on behind `?flags=spin-gravity` in the deployed page and looked at on the preview URL.

## Out of scope

- New world generators or cylinder geometry (section 36 and the cylinder tasks).
- Sky and atmosphere changes for a spinning view; a follow-up task if wanted.
