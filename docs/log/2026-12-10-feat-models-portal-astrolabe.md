# 2026-12-10 — Procedural 3D generators: `maglev-portal-arch` (M4) & `builders-astrolabe-shrine` (M3/M6)

- **Tool / model:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-portal-astrolabe`
- **Scope:** Additive procedural 3D generator pair in `tools/models/generate/**` (zero edits to `assets/models/**`, `packages/core`, or existing generators/tests).

## What was built

1. **`tools/models/generate/maglev-portal-arch.ts`** (`ModelKind = 'station'`, `~13.6 × 11.8 × 14.4 m`):
   - M4 Under-Floor Maglev Portal Arch pairing 1:1 with `craft/maglev-transit-car`.
   - Features a 2-tier stepped basalt track-apron foundation grounded flush on `y = 0`, recessed central linear-induction stator trough with guide rails and lane strips, projecting `+z` tapered maglev approach viaduct ramp & passenger boarding stairs (`maxZ > |minZ|`), twin parabolic outer portal arches with parallel alloy induction ribs and staggered cross-ties, triple circular induction-coil halo tori suspended in the arch throat, twin cantilevered pressurized `glass` boarding canopies on `+/-x`, and an overhead transit-crest glazed observation gallery topped by twin telemetry beacon masts (`y = 11.80 m`).
   - Uses all 7 valid semantic base material slots (`primary`, `secondary`, `accent`, `metal`, `trim`, `stone`, `glass`) with `Uint8Array` `materialIds`.
2. **`tools/models/generate/builders-astrolabe-shrine.ts`** (`ModelKind = 'ruin'`, `~10.4 × 13.6 × 11.2 m`):
   - M3/M6 Builder's Astrolabe Shrine monumental ringworld-scale astronomical ruin.
   - Features a 3-tier octagonal stepped stone plinth grounded flush on `y = 0` with a projecting `+z` ceremonial approach stair & flank braziers, 4 radial buttress piers supporting an elevated bronze/alloy sighting gallery, 3 concentric nested gimballed armillary astrolabe rings (`equatorial`, `oblique ecliptic`, `meridian` — smoothly shaded closed tori) enclosing a suspended crystalline central sun-core sphere, and a split celestial sighting spire crown reaching `y = 13.60 m`.
   - Uses all 7 valid semantic base material slots (`primary`, `secondary`, `accent`, `metal`, `trim`, `stone`, `glass`) with `Uint8Array` `materialIds`.
3. **`tools/models/generate/m4-m6-portal-astrolabe.test.ts`**:
   - Verifies closed 2-manifold topology (`0` open boundary edges, `0` non-manifold edges, `0` degenerate triangles), `min.y === 0`, `x = 0` bilateral symmetry, `+z` approach orientation, semantic material coverage, and full `loadGeneratorMesh -> buildLods -> writeGlb` deterministic SHA-256 compilation within `MODEL_LIMITS` budgets.

## Verification & Measurements

| Model | Kind | Verts | `lodTris` `[L0, L1, L2]` | GLB Size | SHA-256 (12) | Manifold Check |
| --- | --- | ---: | --- | ---: | --- | --- |
| `maglev-portal-arch` | `station` | `17,940` | `[5980, 5000, 1000]` | `503,840 B` | `d48ede38372b` | `0` open / `0` non-manifold / `0` degenerate |
| `builders-astrolabe-shrine` | `ruin` | `11,436` | `[3812, 3000, 600]` | `320,336 B` | `697763ed82c2` | `0` open / `0` non-manifold / `0` degenerate |

Checks run:
- `pnpm --filter @arcward/tool-models exec vitest run generate/m4-m6-portal-astrolabe.test.ts` — **4/4 PASS**
- `pnpm exec biome check` on all new files — **PASS**
- `pnpm exec tsc -p tools/models/tsconfig.json --noEmit` — **PASS**
- `node tools/check/src/cli.ts` — **17/17 PASS**
