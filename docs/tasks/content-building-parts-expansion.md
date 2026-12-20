---
id: content-building-parts-expansion
title: "Grow the building part catalogue to about 20 kinds"
milestone: sidekick-build
wave: 57
package: packages/sim
owns:
  - packages/sim/src/building/catalog.ts
  - packages/sim/src/building/types.ts
  - packages/sim/src/building/index.ts
  - packages/sim/src/building/public.ts
  - packages/sim/src/building/enclosure.ts
  - packages/sim/src/building/enclosure.test.ts
  - packages/sim/src/building/log.ts
  - packages/sim/src/building/log-shared.ts
  - packages/sim/src/building/log-snapshot.ts
  - packages/sim/src/building/building.test.ts
  - packages/sim/src/building/log-split.test.ts
  - packages/render/src/building/**
  - packages/ui/src/panels/building/**
  - apps/web/src/building/types.ts
  - apps/web/src/building/store.ts
  - apps/web/src/building/boot.ts
  - apps/web/src/building/boot/**
  - apps/web/src/building/boot.test.ts
  - apps/web/src/building/building-v3.browser.test.ts
  - apps/web/src/building/shared-sync.ts
  - apps/web/src/building/render-bridge.ts
  - apps/web/src/building/render-bridge.test.ts
  - apps/web/src/building/render-bridge.browser.test.ts
  - apps/web/src/shared-edits/player-tools.ts
  - apps/web/src/shared-edits/player-tools.test.ts
depends_on: []
critical_path: false
size: L
design: [77-sidekick-building.md, 39-ai-sidekicks.md]
---

## Goal

Builds need more than 5 part kinds to be fun and to look right at our visual bar.

Hand placement requires `building`. Offer the expanded catalogue only when both
`sidekick` and `sidekick-build` are also enabled. Gate new choices, not the ability
to read a saved world.

## Produces

About 15 new kinds (floor, stair, door frame, window wall, arch, post, fence, railing, bridge deck, lamp, roof ridge, ramp, column, platform, canopy) with specs, kind ids appended (never renumbered), 2 to 4 material variants each, and render models through the model pipeline.

## Steps

1. Write regression tests first: pin the original five ids, load a pre-expansion
   snapshot without `mat`, and exercise placement, replay and snapshot round trips
   with a non-default variant. Test the hand-placement flag combinations below.
2. Append kinds to `BUILDING_PART_KINDS` and update specs, ids and wear factors.
   Check every kind has a finite wear factor. Validate optional `mat` against that
   kind's variants (design 77 §3). Preserve it through placement, record copies,
   log replay, snapshots, web storage and the render bridge. Omission keeps the
   original appearance; reject invalid selections before placement.
3. Keep HUD metadata and `selectedPart` validation in sync with the catalogue.
   Use the same available choices for panel buttons, action events and keyboard
   cycling. Test direct selection as well as cycling in both directions.
4. Keep the shared-edits adapter compatible with the widened local kind union.
   Test that the original five mappings still work and unsupported local parts
   never emit invalid or misleading shared operations.
5. Each part meets the visual bar; screenshots in the log.
6. Render through the existing building instance buffer; no new pass; record frame cost with 512 parts.

## Definition of done

- With `?flags=building,sidekick,sidekick-build`, every new kind can be selected
  and placed by hand, and the HUD reports the actual selection.
- With `building` alone or either sidekick flag missing, only the original five
  are offered, in the original order. With `building` disabled, no hand placement.
- Old worlds load unchanged. Saving and reloading a new part preserves its kind
  and material, even if the expanded picker is no longer enabled.

## Out of scope

Sidekick behaviour, new shared-edit wire types and changes to `packages/core`.
Consume the resolved flags in the building bridge; `web-sidekick-build-integration`
(#7205) still owns flag registration and the end-to-end sidekick flow. Exercise
flag combinations in bridge tests without waiting for that downstream task.
