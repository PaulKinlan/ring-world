# Seeded fauna turntable (#6492)

Compare catalog specimens with the existing showcase and expose the actual mesh path.

## Replay

Run `pnpm wb render` and open
`/wb/render/fauna.html?ring=amber-hollow&species=0&mesh=auto&angle=side&lod=0&gait=0&spin=0&play=0&t=0.42`.
Select the field-guide specimens in the first group. Change the mesh selector
to omit a genome or disable the atlas. The address bar tracks control changes.
Use `hud=0` for capture. The studio retains tuned lighting and the metric
ground plane so only the specimen changes. The legacy lineup and herd remain.

From the root, regenerate with `node packages/render/workbench/species-generate.mjs`.
This offline tool uses the web transforms, Field Guide and actual render bridge.
The workbench only imports the serialized descriptors. Regeneration matched
byte for byte. Run the additional workbench tests explicitly with
`node --test packages/render/workbench/species-turntable.test.ts`.
The package Vitest configuration only discovers tests under src.

## Evidence

Local Chromium, software WebGPU, 800 × 500, Low. Inspected a packed fauna
message on `/r/amber-hollow/ba-bil?class=small&flags=fauna,class-atmosphere&terrainVersion=1`.
Its 192-instance batch carried the same complete descriptor for ID 0 as
Kezir Lofin (seed 5659365706050884342, hash 1230359982). This compares the game
data path, not the visibility of a particular animal on the player camera.
The workbench drew one visible animal, two draws, one modular slot, 164520 GPU
bytes. Captured front, side and front34 with fixed pose at LOD 0, 1 and 2.
On delvor-furraszen ID 0 is Kigomer (1529003594) and ID 8 is Masganas
(763809881). Switching between all three reached at most two resident slots.
The legacy lineup restored five animals and zero resident slots. Missing
genomes get a separate preview key because removing morphology alone leaves
the previously compiled slot resident on that ring.

Both standalone tests passed, including 36 ring switches with a counted
buffer mock, ID 8 in a one-entry batch and invalid URL handling. The original
stage pass moved unchanged to fauna-stage.ts to keep the host below its LOC
limit. No game or shader changes. Real adapter timings and visual comparison
on hardware are outstanding. The /wb/ routes use the web Vite dev server.
