# 2026-12-10 — Procedural 3D Models: M5 Survival Supply Cache & M6 Axial Docking Ring

- **Agent / Tool:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-supply-axial`
- **Scope:** Strictly new files in `tools/models/generate/**` + this log (`assets/models/**` untouched; all 8 new generators will batch-publish `67 -> 75` GLBs once generator PRs merge).

## What Was Built
1. **`tools/models/generate/survival-supply-cache.ts`** (`ModelKind = 'prop'`, M5 Survival & Salvage, `~1.60 × 1.10 × 1.24 m`):
   - Weighted composite skid runners & corner anchor feet grounded flush on `y = 0.000 m` with a `+z` front bumper pad (`maxZ > |minZ|`).
   - Chamfered weatherproof alloy locker hull with recessed waterproof gasket seal, overhanging pressure-sealed hinged lid, corner impact bumpers, vertical stiffening ribs, recessed side carry-handle bails, and rear hinge knuckles.
   - Twin projecting `+z` toggle clasp latches, 4 braided-steel tie-down loop tori on corner lugs, recessed top photovoltaic trickle-charger `glass` strip, `+z` translucent solar-charge status gauge lens with glowing LED bar, and top recovery-beacon locator dome (`y = 1.10 m`).
2. **`tools/models/generate/axial-docking-ring.ts`** (`ModelKind = 'station'`, M6 O'Neill End-Cap Zero-G Axial Docking Collar, `~12.8 × 12.6 × 10.6 m`):
   - Armoured hull-mount cradle plinth grounded flush on `y = 0.000 m` with twin splayed cradle piers and diagonal shock struts carrying the vertical axial docking collar.
   - Massive octagonal pressurized docking bulkhead collar (`cy = 6.20 m`, clear bore `rIn = 3.12 m`) with recessed zero-G inner liner, rear umbilical sleeve, forward approach flange, 4 concentric metal/trim docking collar tori, 8 illuminated `+z` `glass` airlock observation viewports, and 8 approach alignment strobe bars.
   - 4 symmetric radial magnetic grapple capture arms (`±45°, ±135°`) with turret bases, twin hydraulic linkage struts, articulated capture jaws & glowing lock-on cores extending to `z = +5.44 m` (`maxZ > |minZ|`), plus a 12-o'clock flight-control observation blister and 4 radial telemetry antenna booms (`y = 12.60 m`).
3. **`tools/models/generate/m5-m6-supply-axial.test.ts`**:
   - Verifies closed 2-manifold CCW outward geometry (`0` open/non-manifold/degenerate), exact `min.y === 0`, spec heights, `x = 0` symmetry, `+z` forward alignment, all 7 `MODEL_BASE_MATERIALS`, `Uint8Array` `materialIds`, `loadGeneratorMesh -> buildLods -> GLB` round-trip (`prop <= 3,000`, `station <= 6,500`), and byte-exact SHA-256 determinism.

## Measurements
- `survival-supply-cache` (`prop`): `5,976` verts, `lodTris = [1992, 1000, 250]`, `164,268 B` GLB, `sha256 = 0aa6fb9bb878`
- `axial-docking-ring` (`station`): `18,588` verts, `lodTris = [6196, 5000, 1000]`, `520,688 B` GLB, `sha256 = 7fd3ab567549`

## Verification
- `@arcward/tool-models` Vitest (`generate/m5-m6-supply-axial.test.ts`): `1/1` file, `4/4` tests PASS (`546 ms`)
- `biome check` (`3` files): `0` issues
- `tsc -p tools/models/tsconfig.json --noEmit`: `0` errors
- `node tools/check/src/cli.ts`: `17/17` PASS
