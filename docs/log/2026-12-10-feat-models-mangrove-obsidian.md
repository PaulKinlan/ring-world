# 2026-12-10 — Procedural 3D Models: Mangrove Stilt Outpost & Obsidian Monolith Beacon

- **Agent / Tool:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-mangrove-obsidian`
- **Scope:** Strictly new files in `tools/models/generate/**` + this log (`assets/models/**` untouched while PR #3353 is open).

## What Was Built
Paired 1:1 with the `mangrove-deltas-v1` and `obsidian-steppes-v1` world generators:

1. **`tools/models/generate/mangrove-stilt-outpost.ts`** (`ModelKind = 'station'`, `~11.2 × 11.8 × 13.2 m`):
   - 12 grounded flared stone tidal footings (`y = 0.000 m`), composite timber pilings with steel gusset collars and staggered diagonal X-bracing, plus deep under-deck cross-girders.
   - Chamfered elevated outpost deck with wrap-around catwalk apron, perimeter handrail stanchions, sloped `+z` boarding ramp with ribbed cleats, tidal landing pier float with bollards, and twin `+z` stone/timber mooring dolphins with marker lanterns (`maxZ > |minZ|`).
   - Weather-sealed central cabin with panoramic wrap-around observation windows, twin rear rainwater catchment tanks, overhanging double-pitched storm canopy roof, and braced navigation beacon mast with circular service ring torus, Fresnel lantern drum, anemometer cross-arm, and zenith finial (`y = 11.80 m`).
2. **`tools/models/generate/obsidian-monolith-beacon.ts`** (`ModelKind = 'ruin'`, `~9.2 × 13.4 × 10.2 m`):
   - 3-tier octagonal volcanic basalt foundation plinth (`y = 0.000 m`), 6 symmetric radial volcanic buttress spurs, heavy rear counter-buttress spine, and a `+z` 5-step ceremonial approach stair flanked by twin brass-capped marker obelisks (`maxZ > |minZ|`).
   - 4-tier stepped faceted obsidian monolith obelisk shaft with deep shadow reveals, carved cornice collars, vertical brass relay conduits, recessed translucent quartz resonance slits, and stepped obsidian pyramidion crowned by a zenith emitter beacon (`y = 13.40 m`).
   - Twin sweeping symmetrical resonant fins flanking `±x` with brass structural spars and accent tuning tips, plus a forward-tilted cantilevered circular brass collector ring, concentric inner calibration torus, 4 diagonal trusses, and 6 crystalline harmonic collector prisms.
3. **`tools/models/generate/mangrove-obsidian.test.ts`**:
   - Verifies closed 2-manifold CCW outward geometry (`0` open edges, `0` non-manifold edges, `0` degenerate tris, positive signed volume), exact `min.y === 0`, `max.y` spec heights, `x = 0` symmetry, `+z` forward alignment, all 7 `MODEL_BASE_MATERIALS`, `loadGeneratorMesh -> buildLods -> GLB` round-trip within `MODEL_LIMITS` (`LOD0 <= 6,500`), and byte-exact SHA-256 determinism.

## Measurements
- `mangrove-stilt-outpost` (`station`): `18,204` verts, `lodTris = [6068, 5000, 1000]`, `510,704 B` GLB, `sha256 = b50c46641bf2`
- `obsidian-monolith-beacon` (`ruin`): `10,452` verts, `lodTris = [3484, 3000, 600]`, `294,752 B` GLB, `sha256 = b35aa2db55ba`

## Verification
- `@arcward/tool-models` Vitest (`generate/mangrove-obsidian.test.ts`): `1/1` file, `4/4` tests PASS
- `biome check` on new files: `0` issues
- `tsc -p tools/models/tsconfig.json --noEmit`: `0` errors
- `node tools/check/src/cli.ts`: `17/17` PASS
