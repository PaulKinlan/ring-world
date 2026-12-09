# Builder ruin kit

Task `assets-model-ruin-kit` (#1108). Four modular ruin pieces built by script from a seed:
`buildRuinPiece(kind, seed)` returns a `SourceMesh` (`@arcward/core`) for `'wall'`, `'tower'`,
`'arch'` or `'plinth'`. Raw geometry only: no engine, no colour, no textures.

## How to use it

- **The seed is a builder culture.** Every piece built with one seed shares a style
  (`ruinStyle(seed)`): masonry courses or cast lifts with panel lines, proportions, batter,
  bevels, coping, inlay bands or a glyph script, tower plan, arch shape, plinth crown, and how
  ruined the culture's works are. A different seed is a different culture.
- **4 m module (`RUIN_MODULE_M`).** All pieces are centred on the origin with the ground at
  `y = 0`, and stand on whole grid cells (`ruinFootprint(kind, seed)`):
  wall 1 x 1 (ends flush at x = ±2 m, so walls butt end to end), arch 2 x 1 (x = ±4 m, the wall's
  thickness, so it replaces two walls in a line), tower 1 x 1 or 2 x 2, plinth 1 x 1 or 2 x 2.
  A footing is sunk `RUIN_SINK_M` (0.5 m) below ground so pieces sit on uneven terrain.
- **Axes** follow decision `2026-12-09-model-placement-and-lod` (PR #1125): right-handed,
  +y up, counter-clockwise front faces, the front is +z (a tower's doorway faces +z, and the
  glyph script reads left to right seen from +z). Walls and arches run along x, so at yaw 0
  they run along the ring's +u.
- **Rubble.** Fallen blocks lie round a piece, outside its footprint. Pass `{ rubble: false }`
  to keep a piece inside its cells.
- **Materials** (`RUIN_MATERIAL`) use the shared model material slots (proposed decision
  `2026-12-09-model-material-slots`, PR #1128; slot names in `RUIN_MATERIALS` for the manifest):
  structure = 5 `stone`; panel = 1 `secondary` (raised panels, plaques, lintels, keystones);
  inlay = 6 `marking` (bands, glyph strokes, rings); broken core = 2 `accent` (fracture faces
  and broken tops, used sparingly). Change the mapping in one place, `mesh.ts`, if the slots
  change.
- **UVs** are a box projection with one uniform scale for the whole piece:
  `uv = metres / largest extent of the piece`, so a detail texture keeps the same density on
  every face. Multiply by the extent in the shader to tile in metres.

## How it is built

Every piece is a set of closed solids: bevelled hexahedra (blocks, lifts, voussoirs, slabs,
inlay strips; any eight corners, mapped from a bevelled unit cube) and prisms (column stubs).
Real joints keep solids apart, so no two share a vertex, and every edge of the mesh belongs to
exactly two triangles of one solid. Normals are smoothed inside a 32 degree crease, so block
edges stay crisp. Pieces break by a break line (level, slope, notches, noise); masonry blocks
fall whole and nothing floats, cast lifts snap along jagged fracture strips.

| File | What |
| --- | --- |
| `index.ts` | `buildRuinPiece`, kinds, footprints, exports |
| `style.ts` | `ruinStyle(seed)`: the culture |
| `mesh.ts` | `MeshBuilder`: hexahedra, prisms, welding, normals, uvs |
| `run.ts` | Straight runs of masonry or cast lifts, panels, inlay and glyphs, rubble, break lines |
| `wall.ts`, `tower.ts`, `arch.ts`, `plinth.ts` | The pieces |
| `rng.ts` | Seeded random streams |
| `ruins.test.ts` | Closed solids, limits, footprint, seeds differ, same bytes |
| `preview.ts`, `render-previews.ts` | CPU preview renderer (no GPU) and the script that writes `previews/` |

## Previews

`node tools/models/generate/ruins/render-previews.ts [outDir] [seeds]` writes `previews/`:
each piece for cultures 9, 1 and 14 (`wall.png`, `tower.png`, `arch.png`, `plinth.png`), and
each culture's pieces assembled on the grid (`lineup-<seed>.png`). The preview palette is for
previews only; in the game the look comes from the material id and the province palette.
