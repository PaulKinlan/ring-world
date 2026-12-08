---
id: contract-explore
title: "Contracts for the explore loop: features, discoveries, waypoints and the atlas"
milestone: M1.6
wave: 5
package: packages/core
owns:
  - packages/core/src/explore.ts
  - packages/core/src/explore.test.ts
  - packages/core/src/messages.ts   # additive: new message types, one job kind, one optional field
  - packages/core/src/budgets.ts    # explore lines only
  - packages/core/src/index.ts
depends_on: [m1-integration]
critical_path: true
size: S
design: [20-core-loop.md, 07-world-addresses.md, 28-lore-and-discovery.md]
---

## Goal

The additive `core` types that let worldgen, sim, ui and the app build the explore loop of
20 in parallel: notable features, the discovery event, waypoints and the atlas. Merged by
the planning agent; run the whole-workspace typecheck.

## Consumes

`RingPos`, `RingKey`, `SurveyResult`, `GenJob`/`GenResult`/`GenResultOf`, `MainToSim`,
`SimToMain`, `BUDGETS` as merged (plant and water jobs are already in the unions).

## Produces

- `explore.ts`:
  - `type FeatureKind = 'peak' | 'ridge' | 'canyon' | 'basin' | 'vista' | 'shore' | 'waterfall'`
    (landforms and vistas only; life, builders' works and sky events join with their own
    systems) and `FEATURE_KIND_IDS` (stable numeric ids, only add).
  - `interface Feature { id: number; kind: FeatureKind; pos: RingPos; score: number; sizeM: number; nameSeed: number }`.
    `id` is unique inside its sector and stable for a ring key; `score` is notability, 0 to 1;
    `sizeM` is the radius inside which standing there counts as arriving; `nameSeed` feeds the
    name generator, so every player sees the same name.
  - `interface SectorFeatures { ringKey: RingKey; i: number; j: number; features: Feature[] }`
    (sector indices as `@arcward/address` uses them; `features` sorted by `score`, best first).
  - `type FeatureRef = { i: number; j: number; id: number }` and
    `featureRefKey(ref): string` (the one text form, used as a storage key).
  - `interface Waypoint { id: number; pos: RingPos; label: string; feature?: FeatureRef }`.
  - `interface AtlasEntry { ref: FeatureRef; kind: FeatureKind; nameSeed: number; pos: RingPos; atMs: number; how: 'arrived' | 'surveyed' }`.
  - `interface AtlasSnapshot { ringKey: RingKey; entries: AtlasEntry[]; waypoints: Waypoint[]; sectorsVisited: number }`.
  - `ATLAS_VERSION = 1`, stored with every saved atlas.
- `messages.ts`:
  - `SurveyResult` gains optional `feature?: { ref: FeatureRef; kind: FeatureKind; nameSeed: number; discovered: boolean }`.
  - sim to main: `discovery` (one `AtlasEntry`), `atlas` (an `AtlasSnapshot`, sent after
    `loadAtlas` and on each change, at most once a second).
  - main to sim: `loadAtlas` (an `AtlasSnapshot` or `null`), `setWaypoint` (`pos`, `label`,
    optional `feature`), `clearWaypoint` (`id`).
  - `GenJob` kind `genSectorFeatures` (`ringKey`, `i`, `j`), `GenResult` kind
    `sectorFeatures` (`data: SectorFeatures`), `GenResultOf` extended. All new message types
    are added to `isMessage`'s known set.
- `budgets.ts`: `sectorFeaturesMs: 30` (one sector's ranked list in a worker, low-end
  laptop), `featureLookupUs: 20` (nearest feature to a point).

## Steps

1. Tests first: id tables unique and stable, `featureRefKey` round trip (negative `j`
   included), `isMessage` knows the new types, `GenResultOf` pairs the new job and result.
2. Types and constants.
3. `pnpm check:all`, then "Ready to merge" for the planning agent.

## Definition of done

Whole-workspace typecheck and tests pass; no existing export changes shape. No visible
effect, so no flag file; say so in the log.

## Out of scope

Player-given names (CL2, open), photo mode (CL3, open), survey upgrades and transit
stations (they need builders' sites and 13), multiplayer "first to discover" (22).
