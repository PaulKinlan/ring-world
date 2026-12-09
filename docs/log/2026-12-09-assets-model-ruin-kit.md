# 2026-12-09 assets-model-ruin-kit (Claude Code, Opus 5.5)

Task: `docs/tasks/assets-model-ruin-kit.md`, issue #1108. PR #1127.

## What I did

- Claimed 05:04 UTC; built on the `contract-models` PR (#1089), merged since.
- `tools/models/generate/ruins/`: `buildRuinPiece(kind, seed)` for wall, tower, arch and
  plinth, all from one mesh builder of bevelled hexahedra and prisms. Details and the module,
  material and uv conventions are in that folder's README.
- The seed is a builder culture (`ruinStyle`): masonry or cast, proportions, batter, coping,
  inlay bands or a glyph script (design 28: the builders' script, a mystery with no text),
  tower plan (4 to 12 sides, 1 or 2 modules), arch shape (round, pointed, parabolic, flat),
  plinth crown (broken column, empty socket, glyph ring), damage.
- Material ids follow the shared slots proposed by the weathering task (#1103, PR #1128,
  decision `2026-12-09-model-material-slots`): structure -> 5 stone, panel -> 1 secondary,
  inlay -> 6 marking, broken core -> 2 accent. The slots have no "broken" role, so fresh
  fracture faces take the accent; my choice, noted on #1128, one constant to change.
- Previews drawn by a small CPU rasteriser in the same folder (shadow map, sky light, ACES),
  so no GPU and no engine are involved: `previews/*.png`.

- Planning accepted the slot and axes conventions on #114 (05:27 UTC). Axes: +y up, CCW
  front faces, front +z; the tower doorway moved to +z, and a test checks winding against
  normals and positive volume.

## Measurements

200 seeds per kind, this container (Node 22.23), `buildRuinPiece` with rubble:

| Kind | ms per piece | Triangles, median | Triangles, max | Vertices, max | File estimate, max |
| --- | --- | --- | --- | --- | --- |
| wall | 10.3 | 2,024 | 7,640 | 15,923 | 490 KB |
| tower | 24.7 | 4,312 | 8,580 | 19,735 | 593 KB |
| arch | 12.0 | 2,508 | 5,312 | 11,304 | 346 KB |
| plinth | 8.8 | 1,812 | 7,132 | 17,454 | 518 KB |

Limits (`MODEL_LIMITS.ruin`): 12,000 triangles at LOD 0, 8 materials, 1 MiB per file. File
estimate = vertices x 24 bytes + LOD 0 indices x 4 bytes x 1.3 for the coarser levels.

## Tests

`ruins.test.ts` (vitest, 27 tests, about 10 s): every edge of every piece is shared by exactly
one triangle each way (closed solids) for 24 seeds; triangle, material and file limits; unit
normals and uvs in 0..1; footprint inside whole modules with the base at the sink depth and
wall and arch ends flush; neighbouring seeds give outlines that differ by more than 0.1 m on
average; the same seed gives the same bytes; a wall and an arch of one culture have the same
thickness; every material is used.

## Left for others

- `tools/models/package.json` and `tsconfig.json` belong to `tools-model-glb` (#1097, PR
  #1129). Its tsconfig includes only `src/**`, so these generator files are type-checked only
  once it also includes `generate/**/*.ts`; asked on that PR. Vitest already picks up
  `generate/ruins/ruins.test.ts`. Checked here with a local tsconfig that adds the folder.
- Importing into `assets/models/` is `assets-models-publish`; placing ruins is
  `worldgen-model-sites`.
- Not done: interiors, stairs inside towers, broken arches that also lose a pier entirely.
