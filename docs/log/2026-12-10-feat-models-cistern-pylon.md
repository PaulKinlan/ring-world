# 2026-12-10 — Procedural 3D generators: `desert-wind-cistern` (M3/M5) & `orbital-jump-pylon` (M6)

- **Tool / model:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-cistern-pylon`
- **Scope:** Additive procedural 3D generator pair in `tools/models/generate/**` (zero edits to `assets/models/**`, `packages/core`, or existing generators/tests).

## What was built

1. **`tools/models/generate/desert-wind-cistern.ts`** (`ModelKind = 'station'`, `~11.6 × 12.2 × 12.4 m`):
   - M3/M5 Arid Wind-Catcher & Dew-Condenser Cistern Pavilion designed for `desert-dunes-v1` and `salt-flats-v1` oasis waystations.
   - Features a 3-tier octagonal stepped sandstone foundation grounded flush on `y = 0`, a projecting `+z` shaded water-dispensing portico with sandstone approach stairs and water-level gauge bollards (`maxZ > |minZ|`), a central circular pressurized dew-cistern drum ringed by 8 radial sandstone buttresses and a translucent `glass` condenser clerestory gallery, a vaulted alloy dew-collector dome with triple condenser cooling tori and glowing oculus lantern, and twin bilaterally symmetric slatted wind-catcher towers (`badgir`) reaching exact `y = 12.20 m`.
   - Uses all 7 valid semantic base material slots (`primary`, `secondary`, `accent`, `metal`, `trim`, `stone`, `glass`) with `Uint8Array` `materialIds`.
2. **`tools/models/generate/orbital-jump-pylon.ts`** (`ModelKind = 'ruin'`, `~9.6 × 14.8 × 10.4 m`):
   - M6 Rim-Wall Jump-Gate Calibration Pylon for M6 launch and jump-gate landmarks.
   - Features a 3-tier stepped hexagonal basalt foundation grounded flush on `y = 0` (`phase = π/6` for exact `x = 0` symmetry) with a projecting `+z` calibration ramp, telemetry dais, and twin alignment bollards (`maxZ > |minZ|`), a tapered hexagonal conduit core with recessed dark power channels and vertical `glass` calibration sight-glass bands, 4 symmetric radial triangulated alloy lattice buttresses with staggered X-bracing struts anchored onto basalt foot-pads, triple stacked concentric jump-gate focus rings plus an X-axis-tilted harmonic calibration gimbal torus, and a luminous bi-pyramidal crystal finial crown framed by 4 slender emitter prongs reaching exact `y = 14.80 m`.
   - Uses all 7 valid semantic base material slots (`primary`, `secondary`, `accent`, `metal`, `trim`, `stone`, `glass`) with `Uint8Array` `materialIds`.
3. **`tools/models/generate/m3-m6-cistern-pylon.test.ts`**:
   - Verifies closed 2-manifold directed-edge topology (`0` open edges, `0` non-manifold edges, `0` degenerate triangles, positive signed volume), `min.y === 0`, `x = 0` bilateral symmetry, `+z` approach orientation, all 7 semantic material slots, and full `loadGeneratorMesh -> buildLods -> packSharedLods -> bakeMasks -> encodeModelGlb -> decodeModelGlb` deterministic SHA-256 compilation within `MODEL_LIMITS`.

## Verification & Measurements

| Model | Kind | Verts | `lodTris` `[L0, L1, L2]` | GLB Size | SHA-256 (12) | Manifold Check |
| --- | --- | ---: | --- | ---: | --- | --- |
| `desert-wind-cistern` | `station` | `17,616` | `[5872, 5000, 1000]` | `495,416 B` | `018447039ead` | `0` open / `0` non-manifold / `0` degenerate |
| `orbital-jump-pylon` | `ruin` | `12,708` | `[4236, 3000, 600]` | `353,404 B` | `30f5ac1b2a6a` | `0` open / `0` non-manifold / `0` degenerate |

Checks run:
- `pnpm --filter @arcward/tool-models exec vitest run generate/m3-m6-cistern-pylon.test.ts` — **4/4 PASS**
- `pnpm exec biome check` on all new files — **PASS**
- `pnpm exec tsc -p tools/models/tsconfig.json --noEmit` — **PASS**
- `node tools/check/src/cli.ts` — **17/17 PASS**
