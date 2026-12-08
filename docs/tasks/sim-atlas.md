---
id: sim-atlas
title: "The atlas in sim: discoveries, waypoints and the survey naming what it hits"
milestone: M1.6
wave: 7
package: packages/sim
owns:
  - packages/sim/src/atlas/**
  - packages/sim/src/survey/**     # the feature in the survey result only
  - packages/sim/src/worker.ts     # the new message cases only
depends_on: [contract-explore, worldgen-notable-features, survey-pointer, player-controller]
critical_path: true
size: M
design: [20-core-loop.md, 05-architecture.md, 22-multiplayer.md]
---

## Goal

Sim keeps the player's atlas for the current ring and is the only place that decides
something was discovered: arriving at a feature, or surveying it, records it once and
tells the page.

## Consumes

`AtlasSnapshot`, `AtlasEntry`, `Waypoint`, `FeatureRef`, the `loadAtlas`, `setWaypoint`,
`clearWaypoint`, `discovery` and `atlas` messages and the optional `SurveyResult.feature`
from `contract-explore`; `featuresNear` and `sectorFeatures` from
`worldgen-notable-features`; the survey ray and the view as merged.

## Produces

- An atlas system stepped with the sim tick: each tick it asks `featuresNear` for the
  player's position (cached per walking-scale cell, so a still player costs nothing) and
  records an `'arrived'` entry when the player is inside a feature's `sizeM`.
- The survey ray snaps to the best feature within 2 degrees of the aim point and fills
  `SurveyResult.feature`; a surveyed feature gets a `'surveyed'` entry, upgraded to
  `'arrived'` on arrival.
- `sectorsVisited` counts distinct sectors the player has stood in.
- Waypoints: set on a position or a feature, at most 16, oldest dropped; ids never reused
  in a session.
- Messages out: `discovery` for each new entry, `atlas` after `loadAtlas` and after each
  change (at most once a second). `loadAtlas` replaces the state; a snapshot for another
  ring key is ignored and reported with `obs`.
- Everything is deterministic from the inputs: no wall-clock time except `atMs` on an entry.

## Steps

1. Tests first, against a fake feature source: one discovery per feature however long the
   player stands there; surveyed then arrived upgrades the entry; flying over at height
   does not count as arriving; `loadAtlas` then walking adds to it; waypoint limit; a
   snapshot round-trips through `structuredClone`.
2. The system, then the survey change, then the worker messages.
3. Flag `sim-atlas`: turns the system on and logs each discovery through `obs`
   (`atlas.discovery`), so it can be checked on the preview before the UI exists.

## Definition of done

Tests pass; the atlas tick stays under 0.1 ms p95 in the sim bench scene; on the preview
with the flag, walking to a debug marker from `worldgen-notable-features` logs one
discovery.

## Out of scope

Saving between visits (`app-atlas-store`), any UI (`ui-atlas-and-waypoints`), shared
discoveries between players (22), survey upgrades.
