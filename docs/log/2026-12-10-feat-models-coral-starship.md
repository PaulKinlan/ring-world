# 2026-12-10 — Procedural 3D Models: M3 Coral Tide Observatory & M6 Starship Docking Cradle

- **Agent / Tool:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-coral-starship`
- **Scope:** Strictly new files in `tools/models/generate/**` + this log (`assets/models/**` untouched while PR #3448 `67 -> 75` GLBs is open).

## What Was Built
1. **`tools/models/generate/coral-tide-observatory.ts`** (`ModelKind = 'station'`, M3 Coastal & Archipelago Tidal Observatory, `~11.6 × 12.8 × 12.6 m`):
   - 8 grounded flared coral-limestone seawall piers (`y = 0.000..3.60 m`) joined by 3-segment masonry surge arches around a dark central tide-gauge well drum, plus a projecting `+z` stepped tidal quay jetty & twin harbor marker bollards (`maxZ > |minZ|`).
   - 16-sided cantilevered promenade deck with bronze double handrail tori, 16 balustrade stanchions, and 4 symmetric hydrophone winch davit arms.
   - Octagonal observatory rotunda with panoramic glazing band, `+z` entry porch, equatorial bronze sensor torus, translucent hemispherical domed `glass` hydrophone chamber framed by 8 meridian ribs enclosing a glowing acoustic core, and a towering bronze anemometer & wave-radar mast reaching `y = 12.80 m`.
2. **`tools/models/generate/starship-docking-cradle.ts`** (`ModelKind = 'station'`, M6 Rim-Port Orbital Jump-Ship Service Cradle & Fuel Gantry, `~13.8 × 13.4 × 15.2 m`):
   - Grounded armoured ferro-basalt blast-apron landing pad (`y = 0.000 m`) with recessed centerline flame-deflector trench grates, rear exhaust blast wall, 8 perimeter touchdown guidance strobes, and a sloped `+z` crew/service approach ramp (`maxZ > |minZ|`).
   - 4 articulated starship fuselage cradle chocks contoured along centerline, paired with twin symmetrical braced gantry service towers (`x = ±5.20 m`) carrying elevated launch-control `glass` observation bays, 4 cryogenic LH2/LOX propellant cylinders with reinforcement collar tori, and twin inward-reaching swing-arm umbilical fuel booms.
   - Overhead maintenance bridge truss arch (`y = 10.62..11.55 m`) with central optical docking-alignment sensor pod and twin orbital-clearance strobe masts reaching `y = 13.40 m`.
3. **`tools/models/generate/m3-m6-coral-starship.test.ts`**:
   - Verifies closed 2-manifold CCW outward geometry (`0` open/non-manifold/degenerate), exact `min.y === 0`, spec heights, `x = 0` symmetry, `+z` forward alignment, all 7 `MODEL_BASE_MATERIALS`, `Uint8Array` `materialIds`, `loadGeneratorMesh -> buildLods -> GLB` round-trip (`LOD0 <= 6,500`), and byte-exact SHA-256 determinism.

## Measurements
- `coral-tide-observatory` (`station`): `19,320` verts, `lodTris = [6440, 5000, 1000]`, `539,720 B` GLB, `sha256 = fc31f5e7bf2e`
- `starship-docking-cradle` (`station`): `18,984` verts, `lodTris = [6328, 5000, 1000]`, `530,984 B` GLB, `sha256 = 807a75a698c1`

## Verification
- `@arcward/tool-models` Vitest (`generate/m3-m6-coral-starship.test.ts`): `1/1` file, `4/4` tests PASS (`819 ms`)
- `biome check` (`3` files): `0` issues
- `tsc -p tools/models/tsconfig.json --noEmit`: `0` errors
- `node tools/check/src/cli.ts`: `17/17` PASS
