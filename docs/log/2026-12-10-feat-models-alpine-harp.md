# 2026-12-10 — Procedural 3D Models: M5 Alpine Glacier Shelter & M3/M4 Canyon Wind Harp

- **Agent / Tool:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-alpine-harp`
- **Scope:** Strictly new files in `tools/models/generate/**` + this log (`assets/models/**` untouched while PR #3448 `67 -> 75` GLBs is open).

## What Was Built
1. **`tools/models/generate/alpine-glacier-shelter.ts`** (`ModelKind = 'station'`, M5 High-Altitude Thermal Bivouac Dome for `glacial-lagoons-v1`, `~10.4 × 10.6 × 11.4 m`):
   - 2-tier stepped octagonal stone snow-plinth grounded flush on `y = 0.000 m`, anchored by 6 glacial ice-anchor buttress piers with guy-wire tension struts, dual snow-deck safety ring tori, and a projecting `+z` pressurized storm vestibule hood with 4 snow-clearing entry steps & twin marker beacons (`maxZ > |minZ|`).
   - Faceted 16-sided geodesic thermal alloy dome (`y = 1.84..6.34 m`) braced by 12 radial structural arch ribs and an equatorial thermal-shield collar, fitted with curved glazed `glass` panoramic hearth viewports revealing glowing inner hearth cores, zenith skylight oculus, rear solar-thermal collectors, and a roof-mounted vertical-axis Darrieus wind-turbine mast with dual shroud tori, 3 rotor blades, and zenith rescue strobe (`y = 10.60 m`).
2. **`tools/models/generate/canyon-wind-harp.ts`** (`ModelKind = 'ruin'`, M3/M4 Singing Aeolian Builder-Alloy Canyon Spire for `badlands-hoodoos-v1`, `~8.4 × 13.8 × 9.6 m`):
   - 3-tier carved canyon-stone plinth grounded flush on `y = 0.000 m` opening into a hollow 4-pier acoustic resonance soundboard chamber framed by a vertical bronze aperture ring and central tuning crystal, plus a projecting `+z` ceremonial stepped approach terrace flanked by twin harmonic marker pedestals (`maxZ > |minZ|`).
   - Twin converging outer harp pylons (`x = ±1.85 -> ±1.22 m`) united by a vaulted acoustic crown arch, flanked by twin sweeping aerodynamic wind-scoop cowls (`x = ±4.18 m`), housing twin vertical bronze resonance blades inside the central Aeolian slot spanned by 9 graduated horizontal bronze wind-strings, recessed translucent `glass` harmonic prism lenses, dual concentric upper bronze harmonic collector halo tori with 4 crystalline dampers, and a zenith wind-harmonic spire finial (`y = 13.80 m`).
3. **`tools/models/generate/m3-m5-alpine-harp.test.ts`**:
   - Verifies closed 2-manifold CCW outward geometry (`0` open/non-manifold/degenerate), exact `min.y === 0`, spec heights, `x = 0` symmetry, `+z` forward alignment, all 7 `MODEL_BASE_MATERIALS`, `Uint8Array` `materialIds`, `loadGeneratorMesh -> buildLods -> GLB` round-trip (`LOD0 <= 6,500`), and byte-exact SHA-256 determinism.

## Measurements
- `alpine-glacier-shelter` (`station`): `17,796` verts, `lodTris = [5932, 5000, 1000]`, `500,096 B` GLB, `sha256 = b05c2c4c33a6`
- `canyon-wind-harp` (`ruin`): `11,400` verts, `lodTris = [3800, 3000, 600]`, `319,400 B` GLB, `sha256 = 32f88473684f`

## Verification
- `@arcward/tool-models` Vitest (`generate/m3-m5-alpine-harp.test.ts`): `1/1` file, `4/4` tests PASS
- `biome check` (`3` files): `0` issues
- `tsc -p tools/models/tsconfig.json --noEmit`: `0` errors
- `node tools/check/src/cli.ts`: `17/17` PASS
