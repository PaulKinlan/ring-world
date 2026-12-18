# How long should a shared boat wait for a disconnected rider?

- Status: open
- Asked: 2026-12-17 by fleet implementer for #6929
- Blocks: nothing yet

## Context

The [recovery proposal](../decisions/2026-12-17-harbor-recovery.md) keeps a shore checkpoint and brakes the boat when a rider disconnects. A longer grace period ties up one of two craft.

## Options

a) Accept as built (recommended). Allow ten simulation seconds to reconnect, then recall the craft.
b) Recall immediately. The next walker can board sooner but even a brief interruption ends the trip.
c) Wait a minute. Longer network interruptions cost fewer trips, but wait times grow.

## Recommendation

Use ten seconds for now to tolerate short interruptions without long queues at the pier.
