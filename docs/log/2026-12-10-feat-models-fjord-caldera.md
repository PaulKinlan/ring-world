# 2026-12-10 — Procedural 3D Models: M3/M4 Fjord Tide Beacon & M3/M5 Caldera Canopy Tower

- **Agent / Tool:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-fjord-caldera`
- **Scope:** Strictly new files in `tools/models/generate/**` + this log (`assets/models/**` untouched; once `#3494`, `#3520`, and this PR all merge, 1 atomic batch publish vaults **`75 -> 83` committed runtime 3D GLBs**!).

## What Was Built
1. **`tools/models/generate/fjord-tide-beacon.ts`** (`ModelKind = 'station'`, M3/M4 Coastal Fjord Tidal Lighthouse for `bioluminescent-fjords-v1`, `~10.6 × 14.4 × 11.8 m`):
   - 3-tier terraced octagonal basalt seawall pier grounded flush on `y = 0.000 m`, braced by 6 radial wave-breaker buttress spurs and a projecting `+z` stone boat-landing quay with stepped pier stairs & twin harbor marker lanterns (`maxZ > |minZ|`).
   - Tall tapered 12-sided coastal lighthouse tower with stone belt courses, recessed staircase viewports, `+z` weather-sealed keeper's entry porch, and an arched cantilevered storm-gallery deck carried on 8 corbelled brackets with double bronze handrail tori.
   - Panoramic 16-sided `glass` Fresnel lantern drum framed by 8 bronze astragal ribs enclosing a glowing faceted sea-beacon core, crowned by a bronze cupola dome and zenith lightning finial (`y = 14.40 m`).
2. **`tools/models/generate/caldera-canopy-tower.ts`** (`ModelKind = 'ruin'`, M3/M5 Ancient Redwood Caldera Observation & Thermal-Vent Spire for `redwood-calderas-v1`, `~10.8 × 14.6 × 11.4 m`):
   - 2-tier volcanic caldera basalt foundation plinth grounded flush on `y = 0.000 m`, anchored by 8 spreading root-buttressed stone piers and a projecting `+z` stepped stone causeway stair with twin geothermal marker pedestals (`maxZ > |minZ|`).
   - Tapered fluted octagonal observation spire carrying a wide cantilevered octagonal wooden canopy viewing deck (`r = 5.38 m`) on 8 diagonal timber knee-brace corbel struts with wrap-around wooden balustrades, topped by a panoramic glazed `glass` canopy observation pavilion enclosing a warm hearth core.
   - Dual concentric alloy steam-condenser halo tori (`majorR = 3.25 m` & `2.35 m`) fed by 4 vertical geothermal steam-riser pipes and ringed by 6 translucent condenser sight-glass prisms, crowned by a zenith thermal-spire lightning finial (`y = 14.60 m`).
3. **`tools/models/generate/m3-m5-fjord-caldera.test.ts`**:
   - Verifies closed 2-manifold CCW outward geometry (`0` open/non-manifold/degenerate), exact `min.y === 0`, spec heights, `x = 0` symmetry, `+z` forward alignment, all 7 `MODEL_BASE_MATERIALS`, `Uint8Array` `materialIds`, `loadGeneratorMesh -> buildLods -> GLB` round-trip (`LOD0 <= 6,500`), and byte-exact SHA-256 determinism.

## Measurements
- `fjord-tide-beacon` (`station`): `18,624` verts, `lodTris = [6208, 5000, 1000]`, `521,624 B` GLB, `sha256 = 2ffef4acd296`
- `caldera-canopy-tower` (`ruin`): `14,028` verts, `lodTris = [4676, 3000, 600]`, `387,724 B` GLB, `sha256 = 59c2288cdbb3`

## Verification
- `@arcward/tool-models` Vitest (`generate/m3-m5-fjord-caldera.test.ts`): `1/1` file, `4/4` tests PASS (`798 ms`)
- `biome check` (`3` files): `0` issues
- `tsc -p tools/models/tsconfig.json --noEmit`: `0` errors
- `node tools/check/src/cli.ts`: `17/17` PASS
