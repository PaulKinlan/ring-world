---
id: address-feature-names
title: "Generated names for notable features"
milestone: M1.6
wave: 5
package: packages/address
owns:
  - packages/address/src/feature-names.ts
  - packages/address/src/feature-names.test.ts
  - packages/address/src/index.ts   # one export line
depends_on: [address]
critical_path: false
size: S
design: [20-core-loop.md, 07-world-addresses.md, 28-lore-and-discovery.md]
---

## Goal

Every notable feature has a name that is the same for everyone holding the same link:
"Mount Tavu", "the Mirel Narrows", "Kesh Overlook". Names come from the syllable set the
sector words already use, so they sound like the same world.

## Consumes

The syllable tables in `packages/address/src/syllables.ts`. `FeatureKind` is taken as a
plain string here, so this task does not wait for `contract-explore`.

## Produces

- `featureName(kind: string, nameSeed: number): string`: pure, deterministic, no state.
  One or two generated words plus a form for the kind (peak: "Mount X", "X Peak", "the X
  Horn"; canyon: "X Gorge", "the X Narrows"; vista: "X Overlook"; and so on, three or more
  forms per kind, chosen by the seed). An unknown kind gets the bare generated word.
- The generated words never equal a sector word pair, so a feature name cannot be mistaken
  for an address.

## Steps

1. Tests first: same inputs give the same name; 100,000 seeds give no empty, overlong
   (over 28 characters) or badly cased name; every kind in the `contract-explore` task file
   has at least three forms; the share of repeated names in 100,000 seeds is under 2%.
2. The generator.
3. A golden list of 50 names committed with the test, so a change to the tables shows up
   in review.

## Definition of done

Tests pass; `featureName` for 1,000 names takes under 5 ms (fails only at ten times that).
No visible effect, so no flag file; say so in the log.

## Out of scope

The rude-word filter (it comes back to Paul with the sector words before public release;
this task uses whatever list the sector words use today). Builders' names and lore (28).
