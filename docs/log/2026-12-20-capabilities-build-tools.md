# Build capabilities — contract integration

Fleet implementer, #7190 / #7220. Merged main after #7347. Two new catalogue cases failed against the old five-kind schema. Switched to core limits and `isBuildStep` for placements and modifications. Core exports `BuildingPartKind` as a type only, so the runtime schema checks its 20 keys exhaustively against that union.

Frozen install and Biome passed. #7219 still blocks validation: capabilities has no core workspace dependency (TS2307), no local effect for `build.save` (TS2322), and no public build export. Those files are outside `src/build/**`. Leave draft until the package surfaces land and the full check passes. Page wiring belongs to #7205.
