# Wearable flight rig and vehicle fittings (#7028)

The new rig is a stowed accessory. It uses the Explorer bind pose in metres
(+Y up, +Z facing forward) from tools/models/src/recipes/explorer-suit-parts.ts.
Attach once at the avatar origin in bind pose. The rig has shoulder loops,
a chest fastening, two pairs of folded leaves on transverse hinges, a dorsal
vent stack and twin recessed nozzles. The hip pivots are at x ±0.139, y 1.254.
The blades are static. #6898 owns deployment, skeletal integration and clearance
while moving. This asset does not switch the player to a vehicle.

All eight revised meshes preserve bounds, axes and material tables. Follow
#6899 for the harbor, #6900 for orbital travel, #6901 for maglev and #6908 for
aerial transit. The two assets under #6916 are unchanged on this branch.

| Asset | Compressed bytes | Added bytes | Near / middle / far triangles |
| --- | ---: | ---: | --- |
| Catamaran shrouds and turnbuckles | 73960 | 6664 | 5406 / 4000 / 800 |
| Flight rig | 58980 | 58980 | 3120 / 3120 / 800 |
| Glider flying wires and grips | 98624 | 4700 | 6738 / 4000 / 800 |
| Skiff aft rails and ladder | 79720 | 14196 | 4856 / 4000 / 800 |
| Maglev double door frames | 70904 | 4268 | 5932 / 4000 / 800 |
| Jump ship drive ring bridges | 77836 | 12436 | 6392 / 4000 / 800 |
| Shuttle docking catches | 79236 | 13676 | 5336 / 4000 / 800 |
| Gondola doors following glazing curvature | 81716 | 18236 | 5648 / 4000 / 800 |
| Dirigible counter-handed swept propellers | 104620 | 13068 | 6408 / 4000 / 800 |

Total added storage is 146224 bytes. No new textures, dependencies or runtime
loading paths. Use the command in each SOURCE.md with 'Arcward procedural'
quoted as one argument. Run pnpm models check and the model tool tests.
The targeted generator suites passed all 17 tests. The bounds checks cover
the original eight envelopes and the rig's offset above the foot plane.

Inspected the runtime meshes in an offline Chromium SwiftShader viewer with
illustrative materials. All three detail levels drew nonempty pixels without
WebGL errors, including the static Explorer fit. The initial door trim dipped
under the glazing. Following the cabin rings corrected it. Reducing radial
segments kept the jump ship inside its 6500 triangle regression ceiling.
In-game camera, boarding, animation, draw cost and device timing remain open.
