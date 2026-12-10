# A topopolis is a closed cylinder with its own generator and class

- Status: proposed
- Date: 2026-12-10
- Decided by: proposed by Claude (Sonnet 5.5) for the fork owner; Paul to accept

## Context

The accepted first version of the O'Neill cylinders (`2026-12-09-oneill-cylinder-first-version`) makes a closed cylinder a ring spec with `ends: 'caps'`, optional `bands`, and a `generator` id. A Heaven's River topopolis is a very long, narrow closed habitat whose interior carries four meandering rivers along its length and whose ends are mountain barriers. An earlier experiment modelled it with new spec fields for the enclosure, the end features and a macro terrain layout. Upstream has none of those fields, and `RingClass` and `WorldGeneratorId` are open strings (`2026-12-08-open-ring-classes`).

## Decision

Model a topopolis with no new `RingSpec` fields: a ring class `topopolis` (a content file in `@arcward/content` `ring-classes/`, `ends: 'caps'`, long and narrow proportions) and a world generator id `topopolis-v1` registered in `@arcward/worldgen` alongside `oneill-habitat-v1`. The river courses and the mountain barriers at the two ends are terrain layers of that generator. Each worldgen profile map that keys on the generator id gets a `topopolis-v1` entry, with the same values as `oneill-habitat-v1` until tuned.

## Consequences

- No `packages/core` change, so no contract pull request. If a `KnownWorldGenerator` entry is wanted for documentation, that is a one-line additive contract pull request on its own.
- Existing rings and cylinders stay bit-for-bit the same: the class and generator are used only when asked for, behind `?flags=topopolis` until Paul has walked one.
- The terrain work must keep the four river courses non-crossing and deterministic for a seed, and meet the frame budgets in 08.
- Not chosen: new spec fields for enclosure, end features and macro layout (a second model of closure beside `ends`); a topopolis as a banded cylinder (it has no window strips).
