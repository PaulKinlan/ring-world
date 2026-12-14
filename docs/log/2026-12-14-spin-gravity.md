# Exact spin gravity audit and integration (#6004)

Tool: fleet GPT-6.3 Astra. The sim port (#4567) already landed `world.spin`, `setSpin`, the capsule midpoint frame and substantial craft/transit plumbing. Compared these paths with decision `2026-12-10-spin-gravity-exact-rotating-frame` for #6004.

- End caps are geometry, not an on/off switch for rotation. Sim gravity, microgravity and deflection queries now use the core frame at signed height, including its axis clearance. The velocity-only helper is a compatibility readout, not another force. Stopping spin removes the centrifugal and Coriolis terms, not path curvature.
- Removed traversal feel's scaled gravity from the airborne integrator. Short hops now release upward momentum once, and free falls retain the world's actual acceleration. Elevated decks and gliders map local tangential speed back to hull arc. Craft uses the same frame within its flight envelope. Glide reach uses the planned spinward ground speed.
- Powered fly holds radial speed with thrust. Instant controls set a fresh map velocity every tick; damped flight carries integrated velocity forward. Tangential acceleration and weight use local velocity. Carrying hidden drift between instant commands broke crash replay across epoch boundaries; the stateless instant controller passes that regression.
- Transit is track constrained. Its WASM path was using the nominal ring even mid-ride, defaulting stopped worlds to 1 g and flooring radius at 1 km. It now shares the TS spin resolver and 1 m core clearance. Rebuilt the 3,105-byte kernel from WAT. The 0.35 in transit is a train speed fraction, not a Coriolis multiplier.

## Verification

Tests first: reproduced the differences for open rings, negative height, early release/descent, powered climbs, elevated decks, glider projection/reach and stopped transit. Targeted suites passed after fixes. The first workspace check picked up the new below-datum test before its fix; corrected both initialization and spin changes and ran that suite again. See #6016 for the final clean-head check.

`ARCWARD_NODE_ONLY=1 pnpm --filter @arcward/sim exec vitest bench --run src/sim-tick.bench.ts` on `ced5a9163`, 24 systems, spec spin, 2,000 µs/tick budget (design 08), 5 tests passed:

| Scenario | Pure TS p95 µs | WASM p95 µs |
| --- | ---: | ---: |
| Stationary | 336.94 | 226.94 |
| Cruise 60 m/s | 278.61 | 158.34 |
| Fast flight 150 m/s | 195.28 | 189.24 |
| Cell boundary | 840.36 | 683.19 |

Playwright on [the Worker preview](https://eaa2e294-arcward.kinlan-test.workers.dev/r/amber-hollow?flags=spin-gravity,fly,flight-deck) (`25597a1`): HTTP 200, sim and render workers loaded, Space climbed from h 0 to 44 m. This checks live motion, not a new flag. The exact frame runs at each world's own spin, as in #4567.

Outside this sim change: #6024 tracks the separate picker/flag follow-up from the #4567 log and its missing generated README ownership. #6025 tracks web flight panels that compute their own approximations instead of reading sim telemetry. No root, core or web files changed.
