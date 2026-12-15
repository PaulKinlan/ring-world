---
id: water-house-site
title: "Select one reachable repair site for the water house and publish replay fixtures"
milestone: M4
wave: 51
package: packages/worldgen
owns:
  - packages/worldgen/src/faults/water-house*
  - packages/worldgen/workbench/water-house*
depends_on: []
critical_path: true
size: M
design: [55-repairs-you-can-see-from-anywhere.md]
---

## Goal

Find a real, reachable solo repair site where the player can follow a channel uphill to the split tower. Use an existing fault so the visit has a legitimate saved consequence.

## Consumes

Inspect describeRingFaults, RingFaultDetail, src/faults/faults.ts and classifyFaultScale. Review the current proximity and support requirements in packages/sim/src/ring-repairs and the terrain height API. Never import upper layers into worldgen.

## Produces

A reproducible candidate selection test and small fixture table of ring, class, terrain version, fault ID, position, footprint basis, approach bearing and time. Include a playable /r/ URL with an explicit sector and view.

## Steps

1. Scan a bounded fixed seed set offline. Choose an existing small repair, check slope across the foundation and along a traversable route, water clearance, sight line and collision risk. Reject unsuitable sites deterministically.
2. Pin one primary and two alternate approaches. Walk the primary in Explore without flight or debug movement. Keep pristine and unsupported rings empty and document why a candidate failed.
3. Recompute after reload and seam wrap. Publish the exact inputs and an annotated route in the log. If no supported fault fits, report measured constraints instead of altering fault probability.

## Definition of done

- [ ] Repeated generation gives the same fault ID and transforms. Demonstrate a real walk from ridge to interaction range and back. Include a negative case for a pristine ring, a slope and an excluded window.
- [ ] No changes to existing golden worlds, save keys or generation on bare startup. Any cross-package export goes through its own narrow follow-up.
- [ ] Fixture only. Verify the replay URL on the deployed skeleton. Log reproduction commands, seed or environment, measurements and limitations in docs/log. Run pnpm check on the current head with latest main integrated.

## Out of scope

No new fault kind, terrain edits, player spawn change or server writes. This is fixture selection only.
