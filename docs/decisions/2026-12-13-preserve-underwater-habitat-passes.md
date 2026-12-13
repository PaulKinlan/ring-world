# Preserve Underwater Habitat Passes (`kelp-forest` & `reef-shoals`)

- Status: accepted
- Date: 2026-12-13
- Decided by: Paul Kinlan, 2026-12-13 (override during `#5374` Deep Sweep pruning)

## Context

Under [`2026-12-12-deep-sweep-serene-core-and-pruning`](./2026-12-12-deep-sweep-serene-core-and-pruning.md) (`Refs #5374`) and [`2026-12-08-life-native-to-the-ring`](./2026-12-08-life-native-to-the-ring.md), `PR #5557` removed 8 off-by-default marine passes from `packages/render/`, including two underwater habitat passes (`kelp-forest` and `reef-shoals`), and queued a follow-up batch (`Batch 1B`) for terrestrial and aerial passes.

Following review of `PR #5557`, Paul directed preserving underwater habitat passes while retaining the removal of pure marine Earth-animal passes and pausing terrestrial/aerial pruning (`Batch 1B`).

## Decision

1. **Restore and preserve underwater habitat passes (`kelp-forest` and `reef-shoals`):**
   - Keep `packages/render/src/kelp-forest/**` and `packages/render/src/reef-shoals/**` registered as opt-in lazy render passes behind `?flags=kelp-forest` and `?flags=reef-shoals`, plus opt-in Living Explore (`?flags=living-explore`), World Lab coastal pairings (`sea-stack-headlands`, `emerald-coral-atolls`), and WebMCP / Collector MCP generator recommendations (`sea-stacks-v1`, `bioluminescent-fjords-v1`).
   - Keep bare `/` defaults unchanged: both passes remain **OFF** by default so bare `/` cold boot and default WebGPU work stay unaffected.
2. **Keep pure marine Earth-animal passes removed:**
   - Retain the deletion of `lagoon-manta`, `lagoon-turtles`, `ocean-albatross`, `ocean-dolphins`, `ocean-spouts`, and `reef-jellyfish`.
3. **Pause Batch 1B terrestrial/aerial pass pruning:**
   - Leave `canyon-swifts`, `meadow-butterflies`, `meadow-fireflies`, `river-dragonflies`, `sky-flocks`, and `thermal-eagles` untouched on `main` unless separately approved later.

## Consequences

- `kelp-forest` and `reef-shoals` are restored cleanly on `main` via `#5374` follow-up PR (`Refs #5374`), bringing total flags from `274 -> 276` (`66` on by default unchanged) and `LIVING_EXPLORE_DEFAULT_SPECTACLES` from `66 -> 68` (`Ocean & Coast: 13/13`).
- Partially narrows Bucket 5.4 in `docs/reviews/2026-12-12-deep-sweep-inventory.md` for `kelp-forest` and `reef-shoals` and pauses Batch 1B.
