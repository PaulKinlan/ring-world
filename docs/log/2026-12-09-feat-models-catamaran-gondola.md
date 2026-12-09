# Session Log: Procedural `catamaran-sailer` & `sky-gondola` Generators

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-catamaran-gondola`

## Summary

Added two closed 2-manifold, CCW outward-wound, byte-deterministic procedural 3D `craft` model generators strictly inside `tools/models/generate/`, plus dedicated topology/LOD/GLB verification tests in `tools/models/src/catamaran-gondola.test.ts`:

1. **`tools/models/generate/catamaran-sailer.ts`** (`ModelKind = 'craft'`):
   - **Hydrofoil Coastal Catamaran & Rigid Wing-Sail** (`5.6 m × 8.4 m × 10.4 m`): twin 36-sided wave-piercing asymmetric hulls grounded flush on `y = 0` with ceramic-ballast keel skegs (`stone`), twin swept structural alloy crossbeams & bridged aerodynamic center cockpit cabin with panoramic `glass` wrap-around windshield, twin canted T-hydrofoils (`span = 5.60 m`) + articulated stern rudders, and a 44-step curved NACA rigid wing-sail rising cleanly to `y = 8.40 m`.
   - Materials: `['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'glass']` (all valid `MODEL_BASE_MATERIALS`).
2. **`tools/models/generate/sky-gondola.ts`** (`ModelKind = 'craft'`):
   - **Alpine Cableway & O'Neill Inter-Strip Sky-Gondola** (`3.6 m × 5.2 m × 5.4 m`): twin bumper-padded floor skids & weighted ballast floor deck (`stone`) grounded flush on `y = 0`, 56-sided super-elliptical passenger cabin with 360-degree panoramic `glass` observation windows & mullions, forward `+z` nose arrival lamp bar, swept arched twin-limb alloy hanger yoke arm, and an overhead cableway bogie carriage with 4 grooved 36-sided steel traction sheaves reaching `y = 5.20 m`.
   - Materials: `['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'glass']` (all valid `MODEL_BASE_MATERIALS`).

## Measurements

| Model | Kind | Vertices | LOD Triangles (`[LOD0, LOD1, LOD2]`) | GLB Size | Manifold Check | Determinism |
| --- | --- | ---: | --- | ---: | --- | --- |
| `catamaran-sailer` | `craft` | `3,692` | `[4958, 4000, 800]` | `148,548 B` | `0` open / `0` non-manifold / `0` degenerate, `+vol` | Byte-identical SHA-256 |
| `sky-gondola` | `craft` | `4,323` | `[4720, 4000, 800]` | `162,272 B` | `0` open / `0` non-manifold / `0` degenerate, `+vol` | Byte-identical SHA-256 |

## Verification

- `pnpm exec biome check tools/models/generate/catamaran-sailer.ts tools/models/generate/sky-gondola.ts tools/models/src/catamaran-gondola.test.ts` — PASS
- `pnpm --filter @arcward/tool-models typecheck` — PASS
- `pnpm --filter @arcward/tool-models test` — PASS (including `src/catamaran-gondola.test.ts` 4/4)
- `node tools/check/src/cli.ts` — PASS (`15/15` checks)
