# 2026-12-10 — Procedural 3D Models: M4 Shared Wayfinder Cairn & M6 O'Neill Mirror-Array Pylon

- **Agent / Tool:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-cairn-mirror-array`
- **Scope:** Strictly new files in `tools/models/generate/**` + this log (`assets/models/**` untouched while PR #3353 is open).

## What Was Built
1. **`tools/models/generate/shared-wayfinder-cairn.ts`** (`ModelKind = 'prop'`, M4 Shared Worlds `/w/`, `~1.80 × 2.85 × 2.10 m`):
   - 5-tier stacked chiseled basalt slab cairn grounded flush on `y = 0.000 m` with dark recessed basalt shim beds and a projecting `+z` directional trail-pointer plinth & wedge (`maxZ > |minZ|`).
   - 4 angled bronze survey rods anchored in grounded stone footing sockets cinched by a horizontal bronze binding ring torus (`y = 1.08 m`), plus a carved `+z` wayfinding inscription tablet with bronze bezel & illuminated chevron bar.
   - Faceted translucent `glass` star-lantern drum & prism dome (`y = 1.98..2.54 m`) framed by 4 corner bronze-trimmed cage ribs, enclosing a glowing bipyramidal star-lantern heart and crowned by a zenith compass finial (`y = 2.85 m`).
2. **`tools/models/generate/oneill-mirror-array-pylon.ts`** (`ModelKind = 'station'`, M6 Beyond the Ring, `~13.6 × 14.8 × 11.4 m`):
   - Heavy octagonal armoured hull-anchor pedestal grounded flush on `y = 0.000 m` with 4 splayed deck-anchor footing pads and a projecting `+z` orbital transfer docking apron with alignment guide rails & illuminated approach bars (`maxZ > |minZ|`).
   - Towering 4-chord open lattice space-truss spire (`y = 1.15..11.20 m`) across 5 bays with staggered diagonal X-bracing struts, internal torque core, and node collars.
   - Massive 45°-tilted bronze gimbal ring torus (`majorR = 2.55 m`) & horizontal azimuth ring with trunnion pivot boom carrying twin sweeping 45° solar mirror wings (`x = ±6.80 m`), each inlaid with a 3×2 array of beveled `glass` heliostat mirror panes over shaded thermal radiator fins and wingtip alignment beacons.
   - Upper docking beacon mast (`y = 11.20..14.80 m`) with telemetry ring, dipole cross-arm, optical lens drum, and zenith docking strobe finial (`y = 14.80 m`).
3. **`tools/models/generate/m4-m6-cairn-mirror-array.test.ts`**:
   - Verifies closed 2-manifold CCW outward geometry (`0` open edges, `0` non-manifold edges, `0` degenerate tris, positive signed volume), exact `min.y === 0`, spec heights, `x = 0` symmetry, `+z` forward alignment, all 7 `MODEL_BASE_MATERIALS`, `Uint8Array` `materialIds`, `loadGeneratorMesh -> buildLods -> GLB` round-trip (`prop <= 3,000`, `station <= 6,500`), and byte-exact SHA-256 determinism.

## Measurements
- `shared-wayfinder-cairn` (`prop`): `5,244` verts, `lodTris = [1748, 1000, 250]`, `145,236 B` GLB, `sha256 = 994bf957ed30`
- `oneill-mirror-array-pylon` (`station`): `18,216` verts, `lodTris = [6072, 5000, 1000]`, `511,016 B` GLB, `sha256 = d6fdf159dbe6`

## Verification
- `@arcward/tool-models` Vitest (`generate/m4-m6-cairn-mirror-array.test.ts`): `1/1` file, `4/4` tests PASS (`577 ms`)
- `biome check` (`3` files): `0` issues
- `tsc -p tools/models/tsconfig.json --noEmit`: `0` errors
- `node tools/check/src/cli.ts`: `17/17` PASS
