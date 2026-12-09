# 2026-12-09 — `feat(models)`: procedural 3D hero landmark generators (`transit-portal` & `lore-obelisk`)

**Tool / model:** `[antigravity gemini-4-neon]` (agent `scale-specs`)

## What was done

Implemented two brand-new deterministic procedural 3D hero landmark generators in `tools/models/generate/` (Concept Sweep Lens 2 #2, `#2821` / `#186`, zero external deps, zero `packages/core` or `pnpm-lock.yaml` edits) matching `flycycle.ts` / `personal-ship.ts` conventions and per-model material names (`primary`, `secondary`, `accent`, `metal`, `trim`, `glass`):

1. **`tools/models/generate/transit-portal.ts` (`ModelKind = 'station'`):**
   - `18.0 m` wide × `16.0 m` tall × `6.4 m` deep Monumental Ringworld Builder Transit Portal with stepped octagonal threshold plinth & `±z` boarding ramps, paired swept monolithic pylons (`±x`) with buttresses & carved chevron telemetry inlays, 96-segment 12-facet beveled circular ring aperture (`8.0 m` clear bore), inner metal gimbal ring, faceted `glass` energy conduit ring, 16 radial alignment fins + 4 cardinal emitter nozzles, and crowned keystone diamond resonator at `y = 16.0 m`.
   - Every solid is closed 2-manifold with enforced positive signed volume (CCW outward winding), crease-aware unit normals, UVs in `[0, 1]`, and `default` export for `loadGeneratorMesh`.
2. **`tools/models/generate/lore-obelisk.ts` (`ModelKind = 'ruin'`):**
   - `4.4 m` wide × `11.5 m` tall tapered hexagonal Builder Lore Relay Obelisk with 3-tier stepped multi-beveled hexagonal plinth + 6 metal corner tie-down brackets, tapered 24-edge chamfered hexagonal monolith shaft (`y = 1.58..8.75 m`), 3 recessed horizontal glyph collars inlaid with geometric Builder glyph tablets (`accent` + `metal`) around all 6 faces, 6-prong metallic emitter cradle holding a faceted hexagonal `glass` relay crystal, and a hovering tapered hexagonal metallic crown spire (`y = 9.95..11.50 m`) with alignment vanes & glass zenith apex.
3. **`tools/models/src/hero-landmarks.test.ts`:**
   - Full validation suite for both generators: array lengths, unit normals, UVs `[0, 1]`, zero degenerate triangles, welded closed 2-manifold topology (`0` open/non-manifold edges) + positive enclosed volume, nominal bounds & `y = 0` grounding & `x`/`z` symmetry, valid unique `isModelMaterialName` material lists, `loadGeneratorMesh` discovery, 3-LOD simplification within `MODEL_LIMITS`, `packSharedLods` + `bakeMasks` + `encodeModelGlb` / `decodeModelGlb` round-trip, and byte-for-byte SHA-256 GLB determinism.

## Measurements & checks

- **`transit-portal` (`station`):** `7,552` verts, 3 LODs `[7016, 5000, 1000]` tris (vs `[20000, 5000, 1000]`), packed GLB **`260,692 B` (`254.6 KiB` << `1 MiB`)**.
- **`lore-obelisk` (`ruin`):** `6,439` verts, 3 LODs `[4428, 3000, 600]` tris (vs `[12000, 3000, 600]`), packed GLB **`204,088 B` (`199.3 KiB` << `1 MiB`)**.
- `node tools/check/src/cli.ts`: PASS (all 14 checks incl. `models`, `layers`, `exports`, `content-manifest`)
- `pnpm exec biome check tools/models/generate/transit-portal.ts tools/models/generate/lore-obelisk.ts tools/models/src/hero-landmarks.test.ts`: PASS (`3` files, `0` issues)
- `pnpm --filter @arcward/tool-models typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/tool-models test`: PASS (`7/7` files, `117/117` tests)
