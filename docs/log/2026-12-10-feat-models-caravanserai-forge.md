# 2026-12-10 — Procedural 3D generators: `oasis-palm-caravanserai` (M3/M5) & `volcanic-forge-monolith` (M3/M5)

- **Tool / model:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-caravanserai-forge`
- **Scope:** Additive procedural 3D generator pair in `tools/models/generate/**` (zero edits to `assets/models/**`, `packages/core`, or existing generators/tests).

## What was built

1. **`tools/models/generate/oasis-palm-caravanserai.ts`** (`ModelKind = 'station'`, `~13.8 × 11.2 × 14.6 m`):
   - M3/M5 Desert Oasis Courtyard Caravanserai designed for `desert-dunes-v1` oasis trading posts & wayfarer courtyards.
   - Features a 3-tier stepped sandstone courtyard plinth grounded flush on `y = 0` with a projecting `+z` caravan entry gatehouse apron, broad steps, and twin warm lantern bollards (`maxZ > |minZ|`); a central raised octagonal oasis water-basin plinth with recessed pool liner, translucent `glass` mirror water sheet, tiered bronze fountain spout, and dual concentric evaporative-cooling halo tori; flanking `+/-x` shaded timber-lattice colonnades with skylight bays and a rear `-z` vaulted alloy shade-canopy dome rising to `y = 11.20 m`; and four bilaterally symmetric corner wind-arch pavilions crowned by circular bronze wind-scoop halo tori and corner wayfarer lanterns.
   - Uses all 7 valid semantic base material slots (`primary`, `secondary`, `accent`, `metal`, `trim`, `stone`, `glass`) with `Uint8Array` `materialIds`.
2. **`tools/models/generate/volcanic-forge-monolith.ts`** (`ModelKind = 'ruin'`, `~10.4 × 14.4 × 11.2 m`):
   - M3/M5 Geothermal Caldera Forge Monolith designed for `volcanic-caldera-v1` geothermal & builder-forge landmarks.
   - Features a 3-tier stepped hexagonal obsidian pedestal grounded flush on `y = 0` (`phase = π/6` for exact `x = 0` symmetry) with a recessed glowing magma-vent hearth ring and a projecting `+z` obsidian slag-trough ramp, approach dais, and geothermal hearth bollards (`maxZ > |minZ|`); a slotted ember-core obsidian monolith spire (twin symmetric split obsidian halves enclosing an incandescent vertical `accent` magma-crystal core sheathed in tempered `glass` baffles and clamped by rhythmic collar ribs); twin cantilevered multi-tier alloy radiator heat-vanes (`+/-x`) with diagonal truss struts and 6 stacked radiator cooling fins per wing; triple concentric horizontal alloy thermal-flux containment tori plus an X-axis-tilted caldera vent-draft gimbal torus; and a twin-horned obsidian crown framing a faceted volcanic forge-flame prism reaching exact `y = 14.40 m`.
   - Uses all 7 valid semantic base material slots (`primary`, `secondary`, `accent`, `metal`, `trim`, `stone`, `glass`) with `Uint8Array` `materialIds`.
3. **`tools/models/generate/m3-m5-caravanserai-forge.test.ts`**:
   - Verifies directed-edge closed 2-manifold CCW outward topology (`0` open/non-manifold/degenerate edges, positive signed volume), `min.y === 0`, `x = 0` bilateral symmetry, `+z` approach alignment, all 7 semantic `MODEL_BASE_MATERIALS`, and deterministic `loadGeneratorMesh -> buildLods -> packSharedLods -> bakeMasks -> encodeModelGlb -> decodeModelGlb` SHA-256 compilation within `MODEL_LIMITS`.

## Verification & Measurements

| Model | Kind | Verts | `lodTris` `[L0, L1, L2]` | GLB Size | SHA-256 (12) | Manifold Check |
| --- | --- | ---: | --- | ---: | --- | --- |
| `oasis-palm-caravanserai` | `station` | `18,816` | `[6272, 5000, 1000]` | `526,616 B` | `1e3fcce4fcf2` | `0` open / `0` non-manifold / `0` degenerate |
| `volcanic-forge-monolith` | `ruin` | `9,408` | `[3136, 3000, 600]` | `267,600 B` | `b3dff69b6679` | `0` open / `0` non-manifold / `0` degenerate |

Checks run:
- `pnpm --filter @arcward/tool-models exec vitest run generate/m3-m5-caravanserai-forge.test.ts` — **4/4 PASS**
- `pnpm exec biome check` on all new files — **PASS**
- `pnpm exec tsc -p tools/models/tsconfig.json --noEmit` — **PASS**
- `node tools/check/src/cli.ts` — **17/17 PASS**
