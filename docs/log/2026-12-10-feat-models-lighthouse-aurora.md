# 2026-12-10 — Procedural 3D generators: `sea-stack-lighthouse` (M3/M4) & `tundra-aurora-relay` (M3/M6)

- **Tool / model:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-lighthouse-aurora`
- **Scope:** Additive procedural 3D generator pair in `tools/models/generate/**` (zero edits to `assets/models/**`, `packages/core`, or existing generators/tests).

## What was built

1. **`tools/models/generate/sea-stack-lighthouse.ts`** (`ModelKind = 'station'`, `~10.8 × 16.4 × 12.2 m`):
   - M3/M4 Wave-Carved Basalt Sea-Stack Lighthouse designed for `sea-stacks-v1` coastal headland & sea-arch beacons.
   - Features a 4-tier wave-carved octagonal basalt sea-cliff plinth grounded flush on `y = 0` with flank wave-breaker spurs, a projecting `+z` stone boat-landing quay, storm steps, keeper's entry cottage porch, and twin harbor lantern bollards (`maxZ > |minZ|`); a tapered 24-sided masonry lighthouse shaft with recessed storm-shuttered slit windows, paired symmetric climbing stone stair-gallery corbels, and a cantilevered upper watch-gallery deck encircled by dual brass guardrail tori; a translucent `glass` Fresnel lantern room housing an illuminated multi-tier Fresnel lens core framed by brass muntins and concentric optical ring tori; and a ribbed brass cupola dome with acoustic fog-horn ring torus, twin flared brass fog-horn trumpets (`+/-x`), and lightning-vane beacon finial reaching exact `y = 16.40 m`.
   - Uses all 7 valid semantic base material slots (`primary`, `secondary`, `accent`, `metal`, `trim`, `stone`, `glass`) with `Uint8Array` `materialIds`.
2. **`tools/models/generate/tundra-aurora-relay.ts`** (`ModelKind = 'ruin'`, `~9.8 × 14.6 × 10.8 m`):
   - M3/M6 High-Latitude Tundra Aurora Magnetosphere Relay Spire designed for `tundra-taiga-v1` geomagnetic & auroral relay landmarks.
   - Features a 3-tier snow-banked octagonal granite foundation grounded flush on `y = 0` (`phase = π/8` for exact `x = 0` symmetry) with a projecting `+z` snow-ramp telemetry dais, steps, and twin polar induction bollards (`maxZ > |minZ|`); a tapered octagonal relay mast with recessed dark grounding heat-sinks and vertical translucent `glass` auroral-flux sight tubes; twin nested pairs of bilaterally symmetric curving bronze magnetosphere collector C-arcs (closed capped swept arcs) braced cleanly back to the central mast; dual horizontal induction tori plus an X-axis-tilted geomagnetic dipole calibration ring; and a faceted octagonal `glass` crystalline resonator tip enclosing a glowing bi-pyramidal `accent` crystal core framed by 4 slender bronze dipole needles reaching exact `y = 14.60 m`.
   - Uses all 7 valid semantic base material slots (`primary`, `secondary`, `accent`, `metal`, `trim`, `stone`, `glass`) with `Uint8Array` `materialIds`.
3. **`tools/models/generate/m3-m6-lighthouse-aurora.test.ts`**:
   - Verifies directed-edge closed 2-manifold CCW outward topology (`0` open/non-manifold/degenerate edges, positive signed volume), `min.y === 0`, `x = 0` bilateral symmetry, `+z` approach alignment, all 7 semantic `MODEL_BASE_MATERIALS`, and deterministic `loadGeneratorMesh -> buildLods -> packSharedLods -> bakeMasks -> encodeModelGlb -> decodeModelGlb` SHA-256 compilation within `MODEL_LIMITS`.

## Verification & Measurements

| Model | Kind | Verts | `lodTris` `[L0, L1, L2]` | GLB Size | SHA-256 (12) | Manifold Check |
| --- | --- | ---: | --- | ---: | --- | --- |
| `sea-stack-lighthouse` | `station` | `17,976` | `[5992, 5000, 1000]` | `504,776 B` | `c57d87b9e5e2` | `0` open / `0` non-manifold / `0` degenerate |
| `tundra-aurora-relay` | `ruin` | `11,448` | `[3816, 3000, 600]` | `320,640 B` | `290bdcfd35c6` | `0` open / `0` non-manifold / `0` degenerate |

Checks run:
- `pnpm --filter @arcward/tool-models exec vitest run generate/m3-m6-lighthouse-aurora.test.ts` — **4/4 PASS**
- `pnpm exec biome check` on all new files — **PASS**
- `pnpm exec tsc -p tools/models/tsconfig.json --noEmit` — **PASS**
- `node tools/check/src/cli.ts` — **17/17 PASS**
