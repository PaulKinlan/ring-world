# Spin gravity is the exact rotating frame, on every closed cylinder at its own spin

- Status: proposed
- Date: 2026-12-10
- Decided by: proposed by Claude (Sonnet 5.5) for the fork owner; Paul to accept

## Context

Closed cylinders today use an approximate rotating-frame model in `packages/sim/src/cylinder-physics/physics.ts`: gravity tapers linearly with altitude, the spinward weight shift is taken against the rim speed at every altitude, and Coriolis acceleration is scaled by a comfort constant of 0.35 and added as a separate term, with the radial and spinward terms handled in different places. Open rings use constant gravity with no rotating-frame term. The spin contract (`@arcward/core` `spin.ts`, issue #4388) and the sim port (#4567) add the exact frame: centrifugal, Coriolis and Eötvös terms from `r_eff = R - h` and `v_theta = omega * r_eff + v_s`, plus a live spin the player can change.

## Decision

- A closed cylinder (`ends === 'caps'`) integrates motion in the exact rotating frame in the walking capsule, craft, flyer and transit, at its own spin. Coriolis deflection, the spinward weight shift and the angular-momentum drift are not terms anyone adds: they emerge from integrating the frame's centrifugal and velocity-dependent accelerations. The separate approximate Coriolis path is removed.
- There is no comfort scale, constant or setting. Anything a HUD reads (microgravity zone, apparent gravity, deflection hint) is computed from the same frame functions the motion uses, so a HUD and the motion cannot disagree.
- Open rings keep constant gravity at their own spin. A great ring is thousands of kilometres across, so `2 * omega * v` is about `1e-3 m/s^2` at a run, below any visible deflection, and keeping them exact preserves every existing open-ring result bit for bit. A changed spin (the player's control) uses the exact frame on any ring.
- Tests that asserted the old behaviour (the 0.35 scale, the altitude-only taper) are updated with the physical reason in the test: each now asserts the exact frame's value.

## Consequences

- Jumps, drops and gliders on a cylinder deflect and weigh as physics says, at the cylinder's real scale: noticeable on Island Three (R 3.2 km), mild on Rama.
- One model feeds motion and readouts, removing the duplicate approximation.
- Not chosen: a comfort constant or a user setting for Coriolis (it makes the model wrong by a fixed fudge, and the effect is a property of the world, not a preference); applying the frame to open rings at nominal spin (changes every open-ring result for an invisible effect).
