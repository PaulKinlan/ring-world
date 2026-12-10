# 2026-12-10 — Procedural 3D generators: `basalt-geyser-bathhouse` (M3/M5) & `archlight-sundial-obelisk` (M3/M6)

- **Tool / model:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-bathhouse-obelisk`
- **Scope:** Additive procedural 3D generator pair in `tools/models/generate/**` (zero edits to `assets/models/**`, `packages/core`, or existing generators/tests).

## What was built

1. **`tools/models/generate/basalt-geyser-bathhouse.ts`** (`ModelKind = 'station'`, `~12.4 × 11.4 × 13.6 m`):
   - M3/M5 Geothermal Basalt Bathhouse & Steam Conservatory for `volcanic-caldera-v1` and `obsidian-steppes-v1` thermal waystations.
   - Features a 3-tier stepped volcanic basalt foundation grounded flush on `y = 0`, a projecting `+z` heated geothermal terrace basin with coping kerbs, translucent `glass` water sheet, cascading basalt entrance steps, and amber geothermal lantern bollards (`maxZ > |minZ|`), a central basalt rotunda wrapped by a glazed steam conservatory clerestory, twin arched basalt cloister colonnade wings (`+/-x`) with warm hearth braziers and circular steam-vent cowls, 8 arched alloy steam-condenser ribs, and a vaulted alloy steam lantern dome encircled by quadruple heat-exchanger tori crowned by a glazed cupola beacon (`y = 11.40 m`).
   - Uses all 7 valid semantic base material slots (`primary`, `secondary`, `accent`, `metal`, `trim`, `stone`, `glass`) with `Uint8Array` `materialIds`.
2. **`tools/models/generate/archlight-sundial-obelisk.ts`** (`ModelKind = 'ruin'`, `~9.2 × 15.2 × 10.6 m`):
   - M3/M6 Ringworld Archlight Calibration Obelisk.
   - Features a 3-tier octagonal stepped stone terrace grounded flush on `y = 0` (`phase = π/8` for exact `x = 0` symmetry) with radial inlaid bronze hour-marker bars and a projecting `+z` solstice meridian calibration walkway, steps, and sight bollards (`maxZ > |minZ|`), a tapered monolithic obelisk shaft with recessed dark shadow-grooves and translucent `glass` archlight vernier bars, twin bilaterally symmetric stepped gnomon buttress wings (`+/-x`) with bronze sighting chords, a slotted bronze vertical zenith ring (twin symmetric closed C-arcs leaving an authentic overhead zenith light-slit) paired with equatorial & X-axis-tilted oblique calibration tori, and a faceted octagonal `glass` prism crown enclosing a luminous `accent` crystal core (`y = 15.20 m`).
   - Uses all 7 valid semantic base material slots (`primary`, `secondary`, `accent`, `metal`, `trim`, `stone`, `glass`) with `Uint8Array` `materialIds`.
3. **`tools/models/generate/m3-m6-bathhouse-obelisk.test.ts`**:
   - Verifies directed-edge closed 2-manifold CCW outward topology (`0` open/non-manifold/degenerate edges, positive signed volume), `min.y === 0`, `x = 0` bilateral symmetry, `+z` approach alignment, all 7 semantic `MODEL_BASE_MATERIALS`, and deterministic `loadGeneratorMesh -> buildLods -> packSharedLods -> bakeMasks -> encodeModelGlb -> decodeModelGlb` SHA-256 compilation within `MODEL_LIMITS`.

## Verification & Measurements

| Model | Kind | Verts | `lodTris` `[L0, L1, L2]` | GLB Size | SHA-256 (12) | Manifold Check |
| --- | --- | ---: | --- | ---: | --- | --- |
| `basalt-geyser-bathhouse` | `station` | `17,292` | `[5764, 5000, 1000]` | `486,980 B` | `ec517c3df3c8` | `0` open / `0` non-manifold / `0` degenerate |
| `archlight-sundial-obelisk` | `ruin` | `11,748` | `[3916, 3000, 600]` | `328,444 B` | `3245a8c10823` | `0` open / `0` non-manifold / `0` degenerate |

Checks run:
- `pnpm --filter @arcward/tool-models exec vitest run generate/m3-m6-bathhouse-obelisk.test.ts` — **4/4 PASS**
- `pnpm exec biome check` on all new files — **PASS**
- `pnpm exec tsc -p tools/models/tsconfig.json --noEmit` — **PASS**
- `node tools/check/src/cli.ts` — **17/17 PASS**
