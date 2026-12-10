# Spin gravity is the exact rotating frame, on every closed cylinder at its own spin

- Status: proposed
- Date: 2026-12-10
- Decided by: proposed by Claude (Sonnet 5.5) for the fork owner; Paul to accept

## Context

Closed cylinders today use an approximate rotating-frame model in `packages/sim/src/cylinder-physics/physics.ts`: gravity tapers linearly with altitude, and Coriolis acceleration is scaled by a comfort factor of 0.35 and added separately, with the radial and spinward terms handled in different places. Open rings use constant gravity with no rotating-frame term. The spin contract (`@arcward/core` `spin.ts`, issue #4388) and the sim port (#4567) add the exact frame: centrifugal, Coriolis and Eötvös terms from `r_eff = R - h` and `v_theta = omega * r_eff + v_s`, plus a live spin the player can change.

## Decision

- A closed cylinder (`ends === 'caps'`) always uses the exact rotating frame in the walking capsule, craft, flyer and transit, at its own spin. The approximate path in `cylinder-physics` is removed, and its helpers that HUDs read (microgravity zone, altitude gravity, Coriolis hint) are computed from the same exact functions, so a HUD and the motion cannot disagree.
- Coriolis comfort is an explicit user setting (default full strength, `comfortScale` 1) applied to the frame's Coriolis term only, not a constant baked into the model.
- Open rings keep constant gravity at their own spin. A great ring is thousands of kilometres across, so `2 * omega * v` is about `1e-3 m/s^2` at a run, below any visible deflection, and keeping them exact preserves every existing open-ring result bit for bit. A changed spin (the player's control) uses the exact frame on any ring.
- Tests that asserted the old behaviour (the 0.35 scale, the altitude-only taper) are updated with the physical reason in the test: each now asserts the exact frame's value.

## Consequences

- Jumps, drops and gliders on a cylinder deflect and weigh as physics says, at the cylinder's real scale: noticeable on Island Three (R 3.2 km), mild on Rama.
- One model feeds motion and readouts, removing the duplicate approximation.
- `comfortScale` defaults to 1 and is visible in settings; players sensitive to motion can lower it.
- Not chosen: keeping the 0.35 constant (it makes the model wrong by a fixed fudge); applying the frame to open rings at nominal spin (changes every open-ring result for an invisible effect).
