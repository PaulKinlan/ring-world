# Spin gravity is the exact rotating frame, on every ring and cylinder at its own spin

- Status: accepted
- Date: 2026-12-10
- Decided by: Paul (card in thread "Finish O'Neill cylinder worlds", 2026-12-14 00:18 UTC: "Yes, exact physics everywhere"); proposed by Claude

## Context

Closed cylinders today use an approximate rotating-frame model in `packages/sim/src/cylinder-physics/physics.ts`: gravity tapers linearly with altitude, the spinward weight shift is taken against the rim speed at every altitude, and Coriolis acceleration is scaled by a comfort constant of 0.35 and added as a separate term, with the radial and spinward terms handled in different places. Open rings use constant gravity in the walking capsule with no rotating-frame term, although the craft integrator already applies the exact frame on them. The spin contract (`@arcward/core` `spin.ts`, issue #4388) and the sim port (#4567) add the exact frame: centrifugal, Coriolis and Eötvös terms from `r_eff = R - h` and `v_theta = omega * r_eff + v_s`, plus a live spin the player can change.

## Decision

- Every ring and cylinder integrates motion in the exact rotating frame in the walking capsule, craft, flyer and transit, at its own spin. Coriolis deflection, the spinward weight shift and the angular-momentum drift are not terms anyone adds: they emerge from integrating the frame's centrifugal and velocity-dependent accelerations. The separate approximate Coriolis path is removed.
- There is no comfort scale, constant or setting. Anything a HUD reads (microgravity zone, apparent gravity, deflection hint) is computed from the same frame functions the motion uses, so a HUD and the motion cannot disagree.
- There is no exemption for open rings. An open ring rotates too, so its Coriolis force exists; it is small only because the radius is large (`2 * omega * v` is about `6e-3 m/s^2` at a run on a great ring and about ten times that on a small one), and it grows on the small classes and over a long glide. Applying the frame to every ring means the effect is whatever the geometry makes it, not a rule per ring type.
- Tests that asserted the old behaviour (the 0.35 scale, the altitude-only taper, exactly zero spinward drift on an open ring) are updated with the physical reason in the test: each now asserts the exact frame's value, including the small drift an open ring has.

## Consequences

- Jumps, drops and gliders on a cylinder deflect and weigh as physics says, at the cylinder's real scale: noticeable on Island Three (R 3.2 km), mild on Rama.
- One model feeds motion and readouts, removing the duplicate approximation.
- The walking capsule takes its exact (TypeScript) path on every ring, not the flat-ground WASM batch, which has no rotating frame; one capsule per frame makes that cost negligible.
- Not chosen: a comfort constant or a user setting for Coriolis (it makes the model wrong by a fixed fudge, and the effect is a property of the world, not a preference); leaving open rings out (a special case that the craft integrator already does not make).
