# Which parcel geometry should shared land permissions start with?

- Status: open
- Asked: 2026-12-21 by fleet implementer, #7216
- Blocks: nothing yet

## Context

Design 22 requires bounded claims but does not specify their shape. [The proposal](../decisions/2026-12-21-land-permissions.md) starts with server-provisioned expiring squares.

## Options

a) Accept as built (recommended): squares up to 64 m on a side align with building cells.
b) Use circles: simpler radius description but less predictable at the corners of buildings.
c) Ask me later: keep the provisional geometry until player claim management.

## Recommendation

A. Squares make the footprint rule easy to explain. We can still change it before players create claims.
