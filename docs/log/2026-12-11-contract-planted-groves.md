# 2026-12-11 contract-planted-groves (#5132)

Tool: Claude Code (Opus 5.5), project thread "Draw planted groves in the world".

## What I did

- `packages/core/src/groves.ts`: `Planting` and `GrovePos` mirrored from
  `packages/worldgen/src/groves/types.ts` (same shape, so the two are interchangeable by
  structural typing and no worldgen import changes), `MAX_PLANTINGS_PER_RING = 256`,
  `PlantingsUpdate` and `capPlantings()`.
- `packages/core/src/messages.ts`: one additive main -> render message
  `setPlantings { ringKey, plantings, ringTimeS }`, added to the `MESSAGE_TYPES` table.
- Tests first (`groves.test.ts`): the message passes `isMessage` and survives
  `structuredClone` (what a port does to it); the list is capped at 256 in order.

## Notes

- Mirror, not move: moving `Planting` out of worldgen would touch worldgen's files in a
  contract pull request. Worldgen can switch its `types.ts` to re-export from core later
  with no change for its importers.
- `@arcward/sim` also exports a `MAX_PLANTINGS_PER_RING` (256). Nothing re-exports both
  packages with `export *`, so the names do not collide; the sim may import core's later.
- Pure contract, no visible effect, so no flag file. No worker handles the message yet:
  that is `render-planted-groves-world` (#5133).
