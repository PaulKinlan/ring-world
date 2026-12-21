# Runtime 3D models (`assets/models/`)

`craft/wing-suit` combines the Explorer bind pose, flight rig and hinged sails in one lazy mesh; see [its source and regeneration command](craft/wing-suit/SOURCE.md).

Every runtime model in this folder is produced through `pnpm models import` and gated by `pnpm models check` (`tools/check`).

1. **No colour or textures:** models store geometry, octahedral normals, UVs, and 4-byte masks (material id, AO, edge wear, spare) per `MODEL_VERTEX_LAYOUT`; colour comes from the province palette.
2. **Three LODs per model:** finest first, within `MODEL_LIMITS[kind].maxTrianglesPerLod` (`prop`, `ruin`, `station`, `craft`), at most 8 materials, and at most `1 MiB` per `.glb`.
3. **Content-hashed filenames:** `<slug>.<sha256-8>.glb` beside `SOURCE.md` so files cache forever.
4. **Source beside every asset (Rule 5):** every model folder must carry `SOURCE.md` recording `Id`, `Kind`, `Source`, `Licence`, and the exact `Command` that built it.
5. **Manifest stays in sync:** `assets/models/manifest.json` is generated strictly by `pnpm models import` / `pnpm models check` — never edit it by hand.
