---
id: worldgen-edible-life
title: "What is edible and which water is safe, from the ring's own tree of life"
milestone: M5
wave: 47
package: packages/worldgen
owns:
  - docs/tasks/worldgen-edible-life.md
  - packages/worldgen/src/life/edibility/**
  - packages/worldgen/src/index.ts  # additive re-export only
depends_on: []
critical_path: false
size: M
design: [27-survival.md, 75-survival-mode.md, 12-living-world.md]
---

## Goal

Give every species in a ring's tree of life an edibility record, and every water body a safety class, so food in survival is native to the ring (decision `2026-12-08-life-native-to-the-ring`) instead of the hard-coded items in `packages/sim/src/inventory/catalog.ts`. Learning what is safe to eat is per ring (design 75, section 4).

## Consumes

- `generateTreeOfLife`, `Lineage`, `provinceAssemblage` from `packages/worldgen/src/life/tree-of-life/`
- `waterAt` and the water network from `packages/worldgen/src/water/`

## Produces

- `interface Edibility { part: 'fruit' | 'leaf' | 'root' | 'resin' | 'animal-product' | 'none'; food: number; risk: 0 | 1 | 2; needsCooking: boolean }`
- `edibilityOf(spec: RingSpec, speciesId: string): Edibility`
- `type WaterSafety = 'safe' | 'filter' | 'salt' | 'foul'` and `waterSafetyAt(spec, s, u): WaterSafety`
- `edibleNear(spec, s, u, radiusM, out: EdibleHit[]): number` for the survey

## Steps

1. Tests first: same seed, same answers; every ring with life has at least three safe foods in the first ring's arrival province; salt seas are `salt`; still water in hot provinces trends to `filter`.
2. Derive from lineage traits (kingdom, body plan, habitat) with the ring's seed; no lists of names.
3. `edibleNear` uses the existing placement grid; allocation-free.

## Definition of done

- `pnpm check` passes.
- `edibleNear` under 0.1 ms for a 100 m radius (bench).
- Log lists the safe foods found near the arrival point of each golden ring.
- Switched on behind `?flags=survival` where it has a visible effect; log in `docs/log/`.

## Out of scope

- Items and recipes: `content-survival-items`. Eating: `sim-survival-ladder`.
