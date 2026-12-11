# 2026-12-11 contract-planted-groves (#5132)

Tool: Claude Code (Opus 5.5), project thread "Draw planted groves in the world".

## What I did

- `packages/core/src/groves.ts`: `Planting` and `GrovePos` mirrored from
  `packages/worldgen/src/groves/types.ts` (same shape, so the two are interchangeable by
  structural typing and no worldgen import changes), `MAX_PLANTINGS_PER_RING = 256`,
  `PlantingsUpdate` and `capPlantings()`.
- `packages/core/src/messages.ts`: one additive main -> render message
  `setPlantings { ringKey, plantings, ringTimeS }`, added to the `MESSAGE_TYPES` table.
- One additive worldgen job `genGrovePlants { ringKey, key, plantings, timeS }` (`GrovePlantsJob`
  in the `GenJob` union; `GenResultOf` maps it to the `plants` result) and
  `GROVE_REACH_M = 96`. Why: the task file has the render worker run `withGrovePlants` itself,
  but render may not import `@arcward/worldgen` (package layers, `packages/render/AGENTS.md`).
  So render keeps the list and asks a worldgen worker for a grove tile, and worldgen lays the
  groves over the wild plants. `GROVE_REACH_M` lets render tell which tiles a grove can touch
  without worldgen; worldgen's test holds it equal to `GROVE_MAX_RADIUS_M`.
- Tests first (`groves.test.ts`): the message passes `isMessage` and survives
  `structuredClone` (what a port does to it); the list is capped at 256 in order.

## Check

`pnpm check` on ef2f9aa: two unrelated failures, filed. `packages/audio` salar-saltflats wasm
test needs `wat2wasm` (#5141; installed wabt in the container, then it passes);
`apps/collector` rate-limit worker test fails under load and passes alone (#5142). Re-run on
the final commit is recorded on the pull request.

## Notes

- Mirror, not move: moving `Planting` out of worldgen would touch worldgen's files in a
  contract pull request. Worldgen can switch its `types.ts` to re-export from core later
  with no change for its importers.
- `@arcward/sim` also exports a `MAX_PLANTINGS_PER_RING` (256). Nothing re-exports both
  packages with `export *`, so the names do not collide; the sim may import core's later.
- Pure contract, no visible effect, so no flag file. No worker handles the message yet:
  that is `render-planted-groves-world` (#5133).
