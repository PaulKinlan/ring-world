# 2026-12-10 — M4 `maglev-transit-car` & M3 `starwell-observation-spire` Procedural 3D Generators

- **Author:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-m3-m4-maglev-starwell`
- **Scope:** Strictly `tools/models/generate/{maglev-transit-car,starwell-observation-spire,m3-m4-maglev-starwell.test}.ts` + this log file (zero edits to `assets/models/**`, existing generators/tests, `packages/core`, or `pnpm-lock.yaml`).

## What was built

1. **`tools/models/generate/maglev-transit-car.ts` (`ModelKind = 'craft'`):**
   - M4 Under-Floor Tube & Rim-Wall pressurized panoramic observation maglev coach (`~3.8 × 3.6 × 12.4 m`, grounded `min.y === 0`, `x = 0` symmetric, `+z` chamfered bullet nose).
   - Articulated front & rear under-slung maglev bogie skirts resting on ceramic emergency-brake skids (`min.y === 0`) with 12 horizontal bronze linear-induction levitation coil tori, pressurized superellipse-lofted fuselage with aft inter-car bellows coupler, recessed port/starboard panoramic translucent `glass` observation bays framed by 18 radially offset vertical mullions, sloped forward observation cab windshield, arched dorsal translucent `glass` skylight clerestory, and twin bronze dorsal collector busbars on ceramic insulator pylons reaching exact `y = 3.60 m`.
   - **Metrics:** `15,876` verts, `lodTris = [5292, 4000, 800]` (`<= 6,500`), `442,976 B` compiled GLB (`<= 1 MiB`), `sha256 = 07b4f41ef6f9…`, `0` open/non-manifold/degenerate edges, positive signed volume, all 7 `MODEL_BASE_MATERIALS`.

2. **`tools/models/generate/starwell-observation-spire.ts` (`ModelKind = 'ruin'`):**
   - M3 Caves & Starwell Skylight cavern-floor basalt-and-brass observatory plinth (`~9.6 × 12.6 × 10.4 m`, grounded `min.y === 0`, `x = 0` symmetric, `+z` ascending stepped causeway).
   - Stepped 3-tier octagonal basalt plinth with 8 radial cavern-buttress spurs & projecting `+z` 5-step approach causeway flanked by twin glass-lantern posts, tapered octagonal basalt tower shaft wrapped by 8 brass light-conduit ribs & 8 diagonal gallery corbel brackets, cantilevered circular viewing gallery (`r = 3.85 m`) with translucent `glass` floor skylight & 16-stanchion parapet rail, twin brass cradle arms gripping a giant vertical concentric brass light-collector torus (`majorR = 2.15 m`) with inner translucent `glass` collector ring & suspended nadir crystal prism, crowned by a zenith starwell calibration spire reaching exact `y = 12.60 m`.
   - **Metrics:** `13,260` verts, `lodTris = [4420, 3000, 600]` (`<= 6,500`), `367,760 B` compiled GLB (`<= 1 MiB`), `sha256 = f33840bf077c…`, `0` open/non-manifold/degenerate edges, positive signed volume, all 7 `MODEL_BASE_MATERIALS`.

3. **`tools/models/generate/m3-m4-maglev-starwell.test.ts`:**
   - Verifies 2-manifold closed CCW outward geometry (`0` open/non-manifold/degenerate edges), `min.y === 0`, exact height, `x = 0` symmetry, `+z` alignment, all 7 `MODEL_BASE_MATERIALS`, `loadGeneratorMesh -> buildLods -> GLB` round-trip within `MODEL_LIMITS`, `lodTris[0] <= 6,500`, strictly decreasing 3-tier LODs, and byte-exact SHA-256 determinism.

## Verification

- `./node_modules/.bin/biome check tools/models/generate/{maglev-transit-car,starwell-observation-spire,m3-m4-maglev-starwell.test}.ts`: PASS (`0` issues)
- `pnpm --filter @arcward/tool-models typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/tool-models test`: PASS (`32/32` files, `215/215` tests)
- `node tools/check/src/cli.ts`: PASS (`17/17`, incl. `pr-quality-guards`)
