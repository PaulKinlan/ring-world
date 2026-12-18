# Aerial feeders use a local, host-controlled shuttle

- Status: proposed
- Date: 2026-12-17
- Decided by: fleet implementer, pending Paul ([choice](../questions/2026-12-17-aerial-feeder-authority.md))

## Context

The tube graph in [fast travel](../design/13-fast-travel.md) says nothing about
cable clearance, mooring access or seats. A parked fixture is not permission to
board. In particular, the web and sim can disagree about relay repair (#7146).

## Decision

Use one two-seat shuttle per commissioned surface hub, on a separate local spur.
The ring host owns the timetable, seats and safe release. A rider travels one
leg, not through to the next tube station. Use the same authority locally;
never let a shared client assign itself a seat. See the [executable contract](../../packages/sim/src/transit/feeder.ts).

## Consequences

A host can exercise both craft before committing to a wire schema. The visual
fixture stays non-interactive. Live boarding requires a surveyed second stop,
collision and recovery integration, shared transport and an accessible return
path. Neither an arbitrary generated hop nor a client clock is sufficient.
