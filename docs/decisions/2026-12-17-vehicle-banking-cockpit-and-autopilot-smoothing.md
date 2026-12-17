# Vehicle banking & chase-target flight, chase-view cockpit HUD, and autopilot weighted-average smoothing

- **Date:** 2026-12-17
- **Decided by:** Paul
- **Status:** accepted
- **Related issues:** #7182, #7183, #7184

## Context

Manual flight testing on `arcward.app` surfaced three linked flight-experience defects:

1. **Autopilot rollercoaster pumping (#7182):** Terrain-following autopilot took the raw max of four discrete probes (`0 / 30 / 90 / 220 m`), snapped `contourTargetAltM` upward instantaneously on any rising bump, and triggered `cliffAvoidanceActive` (`climbAlpha = dt * 14`) on minor `10 m` bumps.
2. **Blocking & jittering Flycycle/Ship 3D cockpit billboard (#7183):** `apps/web/src/world-screens/cockpit/pose.ts` placed a 1st-person handlebar panel (`forwardM = 0.72 m`) in front of a 3rd-person chase-view craft (`forwardM = 5.5 m`), covering ~40% of the viewport behind the vehicle's tail and jittering due to main-thread `0.01 m` quantized pose updates posted asynchronously to the render worker.
3. **Vehicles pointing at mouse look with zero banking or turning (#7184):** `ModelInstance` in `packages/render/src/models/model.wgsl.ts` only encoded yaw (no pitch/roll), `appendCraftModelInstance` glued the 3D craft rigidly ahead of `cam.yawRad`, and `packages/sim/src/craft/step/mounted.ts` used FPS-strafe camera-aim physics without independent vehicle heading, pitch, or bank-to-turn dynamics.

## Decision

1. **Autopilot (#7182):** Replace reactive point-max following with a 7-probe forward weighted-average terrain corridor (`-60..+340 m`, dyadic weights summing to `1.0`) blended with a safe clearance floor, bidirectional contour filtering, genuine-cliff-only cliff avoidance, vertical acceleration limiting, and calm horizon pitch. Maintain 0-ULP TS/WASM parity.
2. **Cockpit UI (#7183):** Disable the floating 3D world-space cockpit billboard in 3rd-person chase view and replace it with a compact, jitter-free screen-space bottom flight instrument strip (speed, AGL, heading, bank/pitch attitude, boost, waypoint). Reserve 3D diegetic cockpit panels strictly for a dedicated 1st-person interior cockpit camera if/when added.
3. **Vehicle Flight & 3D Attitude (#7184):** Implement chase-target flight with real vehicle inertia and coordinated bank-to-turn physics in `@arcward/sim` (`headingYawRad`, `pitchRad`, `bankRollRad` up to `±35°` on Flycycle and `±55°` on Ship, `A/D` direct bank/turn override, `Alt`/right-drag free-look) plus full 3D `yaw/pitch/roll` orientation for the mounted craft mesh in `@arcward/render` with chase-camera spring follow.
4. **Delivery order:** Land as three sequential, focused pull requests: (1) `#7182` autopilot smoothing, (2) `#7183` screen-space cockpit instrument strip, (3) `#7184` full 3D banking/pitching & chase-target vehicle flight.
