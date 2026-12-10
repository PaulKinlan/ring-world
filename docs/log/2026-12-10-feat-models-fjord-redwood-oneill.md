# 2026-12-10 — Procedural 3D generators: `bioluminescent-fjord-beacon`, `redwood-caldera-observatory`, & `oneill-strip-sky-pier`

- **Tool / model:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-fjord-redwood-oneill`
- **Scope:** Additive 3-model biome-landmark procedural 3D generator batch in `tools/models/generate/**` (zero edits to `assets/models/**`, `packages/core`, or existing generators/tests; sets up our next atomic `85 -> 100` Committed Runtime 3D GLBs batch publish!).

## What was built

1. **`tools/models/generate/bioluminescent-fjord-beacon.ts`** (`ModelKind = 'station'`, `~11.6 × 14.8 × 12.6 m`):
   - M3/M4 Bioluminescent Fjord Navigation Pylon designed for `bioluminescent-fjords-v1`.
   - Features a 3-tier wave-washed octagonal basalt foundation grounded flush on `y = 0` with a projecting `+z` stone boat-mooring jetty, tide-steps, and twin glowing bollards (`maxZ > |minZ|`); a tapered crystalline fjord navigation tower flanked by 4 symmetric curving alloy buttress ribs, twin flank radar pylons, recessed tidal-channel alcoves, and vertical `glass` bioluminescent light columns; triple concentric horizontal navigation halo tori + X-axis-tilted tidal-current harmonic ring; and a faceted crystalline lantern dome crowned by a luminous bi-pyramidal fjord beacon apex reaching `y = 14.80 m`.
2. **`tools/models/generate/redwood-caldera-observatory.ts`** (`ModelKind = 'station'`, `~13.4 × 12.4 × 13.8 m`):
   - M3/M5 Timber-and-Glass Giant-Redwood Caldera Observatory Platform designed for `redwood-calderas-v1`.
   - Features 4 splayed volcanic-stone & redwood timber buttress piers grounded flush on `y = 0`, an elevated circular timber observation deck (`y = 3.60 m`) with dual circular alloy guardrail tori and a projecting `+z` caldera approach ramp, stair flight, and hearth-lantern bollards (`maxZ > |minZ|`); a panoramic timber-and-`glass` caldera canopy conservatory drum; a vaulted alloy skylight cupola dome ringed by dual circular thermal-updraft halo tori; and twin bilaterally symmetric canopy sensor outrigger towers (`+/-x`) with circular halo rings and a caldera beacon apex reaching `y = 12.40 m`.
3. **`tools/models/generate/oneill-strip-sky-pier.ts`** (`ModelKind = 'ruin'`, `~10.4 × 11.6 × 16.4 m`):
   - M6 O'Neill Option B Land-Strip Edge Cantilevered Sky-Pier Overlook designed for `oneill-banded-v1` (`3L+3W`) land-strip cliff edges overlooking structural glass window bays.
   - Features a heavy 3-tier grounded hexagonal basalt counterweight anchor bolted at `-z` (`y = 0`), a dramatic cantilevered glass-and-alloy sky-pier promenade jutting far along `+z` (`maxZ > |minZ|`) with a recessed alloy keel, panoramic translucent `glass` viewing floor, prow balcony, trim guardrails, and glowing lane edge strips; twin bilaterally symmetric inclined cable-stayed mast pylons (`y = 11.60 m`) with 4 pairs of taut alloy stay cables and rear backstays; and dual vertical circular gateway halo tori + X-axis-tilted panoramic prow horizon rings.
4. **`tools/models/generate/m3-m6-fjord-redwood-oneill.test.ts`**:
   - Verifies directed-edge closed 2-manifold CCW outward topology (`0` open/non-manifold/degenerate edges, positive signed volume), `min.y === 0`, `x = 0` bilateral symmetry, `+z` approach alignment, all 7 semantic `MODEL_BASE_MATERIALS`, and deterministic `loadGeneratorMesh -> buildLods -> packSharedLods -> bakeMasks -> encodeModelGlb -> decodeModelGlb` SHA-256 compilation within `MODEL_LIMITS`.

## Verification & Measurements

| Model | Kind | Verts | `lodTris` `[L0, L1, L2]` | GLB Size | SHA-256 (12) | Manifold Check |
| --- | --- | ---: | --- | ---: | --- | --- |
| `bioluminescent-fjord-beacon` | `station` | `16,920` | `[5640, 5000, 1000]` | `477,320 B` | `59639dc9ea7f` | `0` open / `0` non-manifold / `0` degenerate |
| `redwood-caldera-observatory` | `station` | `16,416` | `[5472, 5000, 1000]` | `464,216 B` | `8c384b04e255` | `0` open / `0` non-manifold / `0` degenerate |
| `oneill-strip-sky-pier` | `ruin` | `11,280` | `[3760, 3000, 600]` | `316,280 B` | `874a63708455` | `0` open / `0` non-manifold / `0` degenerate |

Checks run:
- `pnpm --filter @arcward/tool-models exec vitest run generate/m3-m6-fjord-redwood-oneill.test.ts` — **6/6 PASS**
- `pnpm exec biome check` on all new files — **PASS**
- `pnpm exec tsc -p tools/models/tsconfig.json --noEmit` — **PASS**
- `node tools/check/src/cli.ts` — **17/17 PASS**
