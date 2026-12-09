# Session log — 2026-12-09 — `feat-models-aeolian-botanical`

- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-aeolian-botanical`
- **Base:** `origin/main` (`8f1f9e9f`)

## What was done

Added two new procedural 3D architectural generators in `tools/models/generate/` pairing with `canyon-rift-v1` / `desert-dunes-v1` and `cloud-forest-v1` / `terraced-garden-v1` / `oneill-banded-v1`, with zero edits to existing generators, existing tests, `assets/models/**`, `packages/core`, or `pnpm-lock.yaml`:

1. **`tools/models/generate/canyon-wind-spire.ts`** (`ModelKind = 'station'`, `~9.0 × 14.2 × 9.6 m`):
   - Sculpted aeolian wind-harvester & canyon weather spire grounded flush on `y = 0.000 m`.
   - Features a stepped octagonal canyon sandstone bastion plinth with 8 battered anchor buttresses, projecting `+z` wind-tunnel intake porch & 5 entry stairs, fluted stone-and-alloy spire core supporting twin mirror-symmetric vertical helical Darrieus-style bronze wind-vanes framed by dual closed-torus rotor collars, elevated 16-mullion translucent `glass` barometer observation collar, and crowning faceted weather dome, 4-arm anemometer & summit beacon (`y = 14.20 m`).
   - **Metrics:** `18,876` verts, `lodTris = [6292, 5000, 1000]` (`<= 6,500` LOD0 target), `528,176 B` GLB (`<= 1 MiB`), `sha256 = 0f8bcc176628...`, `0` open edges, `0` non-manifold edges, `0` degenerate tris, positive signed volume, all 7 `MODEL_BASE_MATERIALS`.

2. **`tools/models/generate/cloud-botanical-dome.ts`** (`ModelKind = 'ruin'`, `~9.8 × 10.8 × 10.6 m`):
   - Octagonal timber-and-stone terraced botanical conservatory grounded flush on `y = 0.000 m`.
   - Features a stepped 2-tier octagonal stone terrace ringed by 7 buttressed raised stone planter beds, projecting `+z` arched colonnade entry portico with 5 stairs, twin fluted timber columns & 7-voussoir stone arch, octagonal conservatory drum with 8 corner piers & panoramic `glass` bays, and a soaring faceted translucent `glass` botanical dome cupola framed by 8 curved meridian bronze-and-timber dome ribs, mid-latitude tension torus ring & zenith lantern (`y = 10.80 m`).
   - **Metrics:** `12,492` verts, `lodTris = [4164, 3000, 600]` (`<= 6,500` LOD0 target), `347,792 B` GLB (`<= 1 MiB`), `sha256 = d8ed32f39b6f...`, `0` open edges, `0` non-manifold edges, `0` degenerate tris, positive signed volume, all 7 `MODEL_BASE_MATERIALS`.

3. **`tools/models/generate/aeolian-botanical.test.ts`**:
   - Verifies closed 2-manifold CCW outward geometry, grounding (`min.y === 0`), symmetry (`x = 0`), `+z` forward alignment, finite unit normals, clamped UVs `[0, 1]`, valid `MODEL_BASE_MATERIALS`, full `loadGeneratorMesh -> buildLods -> packSharedLods -> bakeMasks -> encodeModelGlb -> decodeModelGlb` progressive 3-LOD budgets within `MODEL_LIMITS` and `<= 6,500` LOD0 tris, and byte-identical SHA-256 GLB determinism.

## Verification

- `biome check` (`3` TS files): **PASS (`0` issues)**
- `pnpm --filter @arcward/tool-models typecheck`: **PASS (`0` errors)**
- `pnpm --filter @arcward/tool-models test`: **PASS (`27/27` files, `195/195` tests in `7.23 s`; `generate/aeolian-botanical.test.ts` `4/4`)**
- `node tools/check/src/cli.ts`: **PASS (`16/16` checks)**
