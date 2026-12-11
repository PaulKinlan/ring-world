# Wading and swimming tuning (sim-water)

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul (decision card, 2026-12-11: "Accept as built"); proposed by Claude Code (Opus 5.5), task `sim-water` (#324)

## Context

Task `sim-water` fixes the depth bands (walk under 0.4 m, wade to 1.4 m, swim deeper) and says
the flow is added to the player's velocity when wading or swimming. It leaves the rest open.

## Decision

- **Wading current is proportional to depth:** 0 at 0.4 m, the full flow at 1.4 m. Adding the
  full flow to someone standing in 0.5 m of water would sweep them along a shallow stream at
  the river's speed; the ramp also makes the switch to swimming seamless.
- **Wading speed** falls linearly from 100% of land speed at 0.4 m to 40% at 1.4 m.
- **Swimming:** 1 m/s (21), 1.8 m/s running; floating with the feet 1.35 m under the surface
  (eyes 0.3 m above it); jump rises and crouch (C) dives at 1.2 m/s; vertical speed settles in
  about 0.3 s, which also stops a fall into deep water. A swimmer stands up below 1.25 m, not
  1.4 m, so the mode does not flicker on the boundary.
- **Groundwater** is not wadeable; only stream, river, lake and sea are.

## Consequences

All are constants in `packages/sim/src/water/controller.ts`; changing them is a one-line pull
request. Breath, cold and drowning (27) build on the `swim` mode and `feetDepthM`.
