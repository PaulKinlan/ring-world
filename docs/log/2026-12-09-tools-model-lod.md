# 2026-12-09 tools-model-lod (#1098)

Tool: Claude Code, Opus 5.5, from Paul's Claude project thread "Build model level-of-detail tool".
Claimed 2026-12-09 05:05 UTC. Pull request #1130.

## What I did

- `tools/models/src/lod/simplify.ts`: `simplifyMesh(mesh, targetTriangles)` and
  `simplifyMeshDetailed` (the same, with a report). Quadric edge collapse (Garland and
  Heckbert) that only ever moves a position onto a neighbouring position, as meshoptimizer
  does. No new vertices are made, so the result **shares the input's vertex arrays** and only
  `indices` is new. All three levels of a model therefore index one vertex buffer, which is
  what `DecodedModel` in `@arcward/core` expects (levels are ranges of one index buffer).
- `tools/models/src/lod/lods.ts`: `buildLods(mesh, kind)`. Each level is simplified from the
  one before, to at most `MODEL_LIMITS[kind].maxTrianglesPerLod[level]`. A level already
  under its ceiling is the previous level unchanged. Throws if a ceiling cannot be met.
- `tools/models/src/lod/index.ts` re-exports both. `src/index.ts` belongs to tools-model-glb
  (#1097); a line exporting `./lod/index.ts` goes there once its pull request (#1129) lands.
- Tests in `simplify.test.ts`, with meshes built in code (`test-meshes.ts`): a uv sphere with
  a uv seam, split poles and a material border at the equator; a box with hard edges and one
  material per face; an open wavy sheet with a material seam down the middle.

## How it keeps the shape

- Open edges: a vertex on an open edge only slides along it. Material borders and normal or
  uv seams (one position, two vertices): only slide along the seam. Where three or more seams
  or open edges meet, the position never moves. Every corner keeps its material id.
- Positions holding the six faces of the bounding box are pinned, so the bounds stay exact.
- No triangle may turn more than about 75 degrees in one collapse, end up facing away from its
  own vertex normals, or become degenerate; the link condition stops non-manifold edges; two
  open edges are never joined across the surface.
- Vertices identical in every attribute are merged first, so a needless split is no seam.
- If the strict pass cannot reach the target it relaxes in two steps (seams and borders may
  move, then corners). The report says which. None of the test meshes needed it except a box
  asked for fewer than its 12 triangles.

## Measurements

`pnpm --filter @arcward/tool-models test`, Node 22 in the cloud container, `measureBudget`:

| Case | Result |
| --- | --- |
| `buildLods` station, 19,800-triangle sphere to 5,000 / 1,000 (L0 kept at 20,000 ceiling) | 116 ms (runner factor 1.00); budget 150 ms, test fails at 1,500 |
| Prop sphere 5,202 tris to 4,000 / 1,000 / 250 | area lost: 0.02% / 0.7% / 2.8%; bounds exact |
| Box 20x20 per face (4,800 tris) to 12 | exact box, every face's area exact |

## Choices

- Plain TypeScript, no `meshoptimizer` dependency: the algorithm is small, it keeps us free of
  a wasm blob in the tool, and our seam and material rules sit in one readable file.
- Triangle ceilings only decide the targets (as the task says). A small model stays the same
  at every level; nothing forces a coarser level when the ceiling is already met.

## Left for later

- Impostors and billboards (out of scope).
- Typecheck of `tools/models` as a whole waits on #1129: its `tsconfig.json` does not yet
  include the DOM and WebGPU types `@arcward/core` needs (told that thread). My files type-check
  cleanly; biome is clean.
- `tools/models/package.json` needs `@arcward/perfkit` in devDependencies for the timing
  test; asked on #1129, as that file is the glb task's.
