# Local aerial feeders (proposed, not player-facing)

[Fast travel](13-fast-travel.md) connects distant stations. A feeder instead
connects one accessible surface hub to a nearby lookout and back. It grants no
discovery, repair or tube access. [Decision and alternatives](../decisions/2026-12-17-aerial-feeder-authority.md).

## Commission a route

`createFeederAuthority` in `@arcward/sim` accepts surveyed **feet** positions,
not cabin pivots. The hub pad must be within 32 m of a generated surface hub;
the lookout is 32–128 m from that pad, on land, not an Option B window. A
sky gondola serves alpine fjords; a solar dirigible serves cloud forests.
Other generators have no service. The integration test uses orbital `umber-reach`,
`st:290:0`, 12 m toward negative u, then 96 m along positive s to the lookout,
with terrain heights from worldgen. This tests routing, not physical clearance.

Before enabling a route the host must verify both pads and the whole swept path
(including suspension or envelope), loaded dry ground, safe slope, headroom,
a walkable approach and a way back independent of boarding. Recheck at use,
including terrain edits, water and other players. Missing evidence means closed.
`clear` checks current safety; `land` must reserve an unobstructed exit for that
rider, restore on-foot control with no inherited velocity and release the lock
only on success. Two simultaneous exits must not stack capsules.

## One writer, two seats

One host per ring and hub serializes commands. Authenticate and rate-limit at
ingress; bind each session to a short opaque avatar ID. Accept only an intent
(board or cancel) and the advertised trip token on an ordered, deduplicated
connection. Never accept rider identity, position, destination, seat or time from
that payload. Look up current feet on the host. Require proximity (2 m), then
`claim` atomically checks grounded eligibility, no other ride/mount, and locks
movement. Hooks are synchronous and non-reentrant. The first free seat wins;
a repeated request cannot evict or duplicate a rider. Reject free movement and
other travel intents while attached. A local host obeys the same rules.

The hub uses the sim relay timetable on ring time, not preview time. The lookout
is half a headway later. Both dwell for 14 s, reserving the first 35% for exits.
Board only in the remaining interval, excluding departure. An occupied leg
keeps its departure and arrival through relay changes. Before departure cancel
returns to the origin. After departure there is no airborne exit: auto-land at
the next stop, try the origin if blocked, otherwise retain the seat and retry.

## Join, disconnect and teardown

Poll `snapshot()` on authority ticks even without observers. Send a full snapshot
on join, reconnect and changes. Scope it to the authenticated service session;
discard prior sessions and non-increasing sequences. `trip` identifies ring,
hub, craft, starting stop and departure. Use `feederProgress(snapshot, ringNowS)`
to locate the leg between pads on the surveyed path, clamped at each end. Render
seat indices directly; never replay boarding or infer occupancy from proximity.
An expired leg with occupied seats is holding for safe release. Presentation
(including reduced motion) cannot change the clock or release a seat.

On disconnect keep the seat through landing, persisting the safe exit for the
same avatar. Reconnection uses that seat or the saved exit, never both. On
shutdown call `close()` before replacing the ring: `recover` must durably record
pending safe recovery at the old origin, revalidating before respawn. A closed
snapshot detaches observers. Never write an old-ring pose to the new ring.

No wire messages, persistence backend, collision survey or boarding affordance
ship with this contract. A decorative fixture is never a boarding authority.
