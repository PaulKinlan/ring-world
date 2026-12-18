# Personal craft from the chase camera · #6897

The Flycycle faces +Z. Four swept accent vanes on each pod repeat the tail fin
profile. The personal ship faces +X. Three stepped fences on each wing follow
the leading edge. Six dark outer nozzle sectors leave the throat continuous.
Both keep the mount transform, materials, bounds and existing asset IDs.

| Craft | GLB bytes before → after | Near triangles | Mid | Far |
| --- | ---: | ---: | ---: | ---: |
| Flycycle | 130760 → 132696 | 13892 → 14084 | 4000 | 800 |
| Personal ship | 65072 → 70452 | 2852 → 3044 | 2852 → 3044 | 800 |

Regenerate from the commands in each craft's SOURCE.md, quoting the licence
as 'Arcward procedural'. Run `pnpm models check` and
`pnpm --filter @arcward/tool-models exec vitest run generate/flycycle.test.ts generate/personal-ship.test.ts`.
All 151 models passed validation and all 14 targeted tests passed.
An offline Chromium SwiftShader viewer decoded the runtime assets and drew
all 30 craft/LOD pairs with nonempty pixels and no WebGL errors.
The viewer uses illustrative shading. No textures or runtime packages added.

For in-game verification open /?flags=craft, equip each vehicle from Craft,
inspect rear and banking views on Low and High, then dismount. Check that
the pilot clears the pod vanes and the camera clears the fins. Actual device
draw counts, camera clearance and frame timings remain to be measured.

The web loader test still expected the earlier meshes. Updated the two exact
vertex counts to match the generated assets (8,683 and 3,486). All ten
production craft files matched the checked-in GLBs byte for byte.
