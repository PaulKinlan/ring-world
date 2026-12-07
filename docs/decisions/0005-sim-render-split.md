# 0005. Simulation is separate from rendering, with a local server in single player

- Status: proposed
- Date: 2026-12-07
- Decided by:

## Context
Multiplayer is wanted later. Adding it to a single-player codebase after the fact usually means a rewrite.

## Decision
Simulation and world generation never depend on rendering. Client and server sides talk through a message interface from the start; in single player both run in the browser.

## Consequences
Some extra structure for the first release. Multiplayer becomes a transport and hosting problem. World generation must be deterministic across machines.
