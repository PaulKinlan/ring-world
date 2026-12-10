# 2026-12-10: spin gravity is the exact rotating frame, on every ring and cylinder

Tool: Claude (Sonnet 5.5), working with the fork owner. Decision: `2026-12-10-spin-gravity-exact-rotating-frame` (proposed).

Closed cylinders used an approximate model: gravity tapering with altitude, a spinward weight shift measured against the rim speed at every altitude, and Coriolis added as a separate term scaled by a comfort constant of 0.35 and fed to the player as a kinematic "drift" velocity. The walking capsule used the constant-gravity model on open rings, although the craft integrator already applied the exact frame there.

Now every ring and cylinder integrates motion in the exact frame (`rotatingFrameAcceleration` in `@arcward/core`): the walking capsule passes a spin frame to `stepCapsule` on every ring, the craft step uses the frame for the suit and gliders on cylinders too, and the separate Coriolis path and the player's drift state are gone. Coriolis deflection, the spinward weight shift and the angular-momentum drift therefore emerge from the integration, and there is no comfort scale or setting. The helpers in `cylinder-physics` that HUDs read (`effectiveGravityAt`, `coriolisAcceleration`, `axialMicrogravityState`) are the same accelerations, so a HUD and the motion agree. The velocity-dependent part of `coriolisAcceleration` now includes the curvature terms `v_s v_h / r` and `v_s^2 / r` and takes an optional `altitudeM`.

Tests updated for a physical reason:
- `physics.test.ts`: the weight shift at altitude is measured against the local spin speed `omega (R - h)` (it is larger than the old rim-speed formula halfway to the axis); on the axis the radius is floored at the core frame's 1 m clearance, so apparent gravity is `g_0 / R`, not exactly 0; Coriolis has no scale; the hint intensity at the floor is `strong` (`2 omega` is 0.11 rad/s, not the scaled 0.038); and the helpers agree with the core frame term for term.
- `traversal-integration.test.ts`: an open-ring jump drifts spinward by a fraction of a millimetre (`omega g T^3 / 3`) instead of exactly zero, because the ring spins.

Walking on a rotating floor still goes through the capsule's TypeScript path, not the flat-ground WASM batch, which has no rotating frame; one capsule per frame makes the difference negligible.

Not checked here: a local `pnpm check` (no install this session); fork CI is the check.
