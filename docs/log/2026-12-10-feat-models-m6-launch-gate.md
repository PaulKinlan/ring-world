# 2026-12-10 — M6 Beyond the Ring 3D Asset Kit: `rim-launch-gantry` & `builders-jump-gate`

- **Author:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-m6-launch-gate`
- **Scope:** Strictly `tools/models/generate/{rim-launch-gantry,builders-jump-gate,m6-launch-gate.test}.ts` + this log file (zero edits to `assets/models/**`, existing generators/tests, `packages/core`, or `pnpm-lock.yaml`).

## What was built

1. **`tools/models/generate/rim-launch-gantry.ts` (`ModelKind = 'station'`):**
   - M6 Rim Launch Port orbital ascent gantry (`~11.2 × 15.6 × 11.4 m`, grounded `min.y === 0`, `x = 0` symmetric, `+z` blast-deflector apron & boarding gangway).
   - Heavy granite blast-trench plinth with recessed flame-diverter cone, circular launch cradle torus ring & 6 magnetic hold-down clamps, `+z` blast-deflector apron with 4 boarding steps & lower blast-shield safety viewports, twin sloped steel A-frame lattice blast towers (`x = ±4.15 m`) with 4 diagonal X-bracing bays, 4 retractable inward umbilical service arms, twin rear cryo-propellant tanks with thermal collars & feed manifolds, upper gantry bridge, central panoramic translucent `glass` launch-control blister cab (24-sided glass drum + 8 radially offset mullions), twin flanking orbital tracking beacons, and summit spin-vector mast reaching exact `y = 15.60 m`.
   - **Metrics:** `15,912` verts, `lodTris = [5304, 5000, 1000]` (`<= 6,500`), `451,112 B` compiled GLB (`<= 1 MiB`), `sha256 = e939642e0c0a…`, `0` open/non-manifold/degenerate edges, positive signed volume, all 7 `MODEL_BASE_MATERIALS`.

2. **`tools/models/generate/builders-jump-gate.ts` (`ModelKind = 'station'`):**
   - M6 ancient Builders' Inter-Ring Jump Gate (`~11.8 × 14.8 × 9.6 m`, grounded `min.y === 0`, `x = 0` symmetric, `+z` ceremonial approach ramp & alignment obelisks).
   - Stepped 3-tier basalt-and-granite foundation plinth with recessed translucent `glass` threshold energy conduit and 4 diagonal anchor bastions, `+z` 5-step ceremonial approach ramp flanked by twin collared alignment beacon obelisks, twin inclined monolithic cradle pylons with equatorial clamp collars, monumental concentric 3-layer vertical closed-torus jump ring (`majorR = 4.35 / 3.70 / 3.38 m` in `primary` / `metal` / translucent `glass` + twin flanking trim rings) framing a clear ~6.2 m fly-through aperture, 8 inward-pointing resonance emitter prongs, 8 outer glyph-boss stabilizer fins, twin crown horns, and zenith inter-ring calibration spire reaching exact `y = 14.80 m`.
   - **Metrics:** `19,212` verts, `lodTris = [6404, 5000, 1000]` (`<= 6,500`), `536,912 B` compiled GLB (`<= 1 MiB`), `sha256 = 7ada761c7c55…`, `0` open/non-manifold/degenerate edges, positive signed volume, all 7 `MODEL_BASE_MATERIALS`.

3. **`tools/models/generate/m6-launch-gate.test.ts`:**
   - Verifies 2-manifold closed CCW outward geometry (`0` open/non-manifold/degenerate edges), `min.y === 0`, exact height, `x = 0` symmetry, `+z` forward alignment, all 7 `MODEL_BASE_MATERIALS`, `loadGeneratorMesh -> buildLods -> packSharedLods -> bakeMasks -> encodeModelGlb -> decodeModelGlb` round-trip within `MODEL_LIMITS`, `lodTris[0] <= 6,500`, strictly decreasing 3-tier LODs, and byte-exact SHA-256 determinism.

## Verification

- `./node_modules/.bin/biome check tools/models/generate/{rim-launch-gantry,builders-jump-gate,m6-launch-gate.test}.ts`: PASS (`0` issues)
- `pnpm --filter @arcward/tool-models typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/tool-models test`: PASS (`32/32` files, `215/215` tests, `7.88 s`)
- `node tools/check/src/cli.ts`: PASS (`17/17`, incl. `pr-quality-guards`)
