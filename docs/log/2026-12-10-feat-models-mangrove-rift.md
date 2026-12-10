# 2026-12-10 — Procedural 3D Models: M3/M5 Mangrove Stilt Sanctuary & M3/M4 Obsidian Rift Monolith

- **Agent / Tool:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-mangrove-rift`
- **Scope:** Strictly new files in `tools/models/generate/**` + this log (`assets/models/**` untouched; once `#3470`, `#3494`, and this PR all merge, all 6 newly merged generators will batch-publish `75 -> 81` committed runtime 3D GLBs!).

## What Was Built
1. **`tools/models/generate/mangrove-stilt-sanctuary.ts`** (`ModelKind = 'station'`, M3/M5 Elevated Tidal Stilt Sanctuary for `mangrove-deltas-v1`, `~11.8 × 11.4 × 13.6 m`):
   - 10 weathered octagonal basalt piling piers grounded flush on `y = 0.000 m` carrying braced composite-timber stilts, bolted bronze flood collars, and staggered diagonal root bracing struts.
   - Elevated octagonal sanctuary deck with cantilevered `±x` tidal lookout balconies, bronze-and-timber perimeter balustrades, and a sweeping 3-segment arched `+z` timber walkway bridge descending to grounded stone boat-landing abutments with glowing welcome lanterns (`maxZ > |minZ|`).
   - Octagonal sanctuary pavilion with panoramic glazing, rear elevated rainwater-catchment cistern with twin bronze binding tori, sweeping 2-tier overhanging woven monsoon canopy roof with hanging bronze lantern ring torus, and crowning beacon lantern drum & zenith finial (`y = 11.40 m`).
2. **`tools/models/generate/obsidian-rift-monolith.ts`** (`ModelKind = 'ruin'`, M3/M4 Fractured Basalt & Fluted Obsidian Builder Monolith for `obsidian-steppes-v1`, `~8.8 × 14.2 × 9.8 m`):
   - 3-tier octagonal volcanic basalt plinth grounded flush on `y = 0.000 m`, ringed by 6 angular fractured columnar-basalt shards, rear counter-buttress fin, and a `+z` 5-step ceremonial approach stair flanked by twin amber brazier pedestals (`maxZ > |minZ|`).
   - Towering fluted obsidian monolith divided by a central vertical rift cleft (`y = 1.70..11.15 m`, 4 stepped setbacks), spanned by 8 horizontal amber-alloy harmonic bridge clamps framing recessed crystalline `glass` light-channel slabs and glowing amber core nodes.
   - Monolithic crown cap uniting both halves, encircled by dual concentric bronze acoustic halo tori with 6 resonant crystal shards and crowned by a needle-sharp acoustic spire finial (`y = 14.20 m`).
3. **`tools/models/generate/m3-m5-mangrove-rift.test.ts`**:
   - Verifies closed 2-manifold CCW outward geometry (`0` open/non-manifold/degenerate), exact `min.y === 0`, spec heights, `x = 0` symmetry, `+z` forward alignment, all 7 `MODEL_BASE_MATERIALS`, `Uint8Array` `materialIds`, `loadGeneratorMesh -> buildLods -> GLB` round-trip (`LOD0 <= 6,500`), and byte-exact SHA-256 determinism.

## Measurements
- `mangrove-stilt-sanctuary` (`station`): `15,816` verts, `lodTris = [5272, 5000, 1000]`, `448,616 B` GLB, `sha256 = 367886f9d83b`
- `obsidian-rift-monolith` (`ruin`): `10,512` verts, `lodTris = [3504, 3000, 600]`, `296,312 B` GLB, `sha256 = 3d73a0b7c78f`

## Verification
- `@arcward/tool-models` Vitest (`generate/m3-m5-mangrove-rift.test.ts`): `1/1` file, `4/4` tests PASS (`648 ms`)
- `biome check` (`3` files): `0` issues
- `tsc -p tools/models/tsconfig.json --noEmit`: `0` errors
- `node tools/check/src/cli.ts`: `17/17` PASS
