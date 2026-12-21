# Shared land permissions before player claim management

- Status: proposed
- Date: 2026-12-21
- Decided by: fleet implementer, pending Paul

## Context

Design 22 describes bounded claims, allowed editors and expiry. Design 37 requires authoritative checks and design 77 checks even empty footprint cells. A part owner alone cannot answer those queries. No player claim management flow exists yet.

## Decision

Start with server-provisioned, expiring square parcels, up to 32 m from the centre on each axis. Store verified ring length in 64 m tiles, a canonical centre, owner player ID and editor IDs. Provision only outside protected places. An authenticated delegated agent uses its player's land rights; part ownership remains separate. Every overlapping claim must permit the operation. Count touching edges, wrap at the seam and ignore height.

The shared edit insert checks the whole 2 m cell or dig brush, and the previous site for move/remove. The viewer sees only denied geometry via `GET /_/w/:ringKey/edits/claims`. Bound this first snapshot to 1024 denied parcels; refuse rather than truncate. Install it in sim with `setLandPermissions(world, expectedRingKey, json)` on the current ring and session; invalidate with `null` on refresh failure or logout. Treat the snapshot as advisory; the database guard always rechecks live policy.

## Consequences

Existing rings start empty. Apply the land-claims migration to the world database before deploying the reader. No client may grant itself a parcel via an edit. Claim creation, visit renewal and a larger spatially paged feed are separate from this permission source. See [the choice](../questions/2026-12-21-land-permissions.md).
