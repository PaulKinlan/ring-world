# 2026-12-10: 161+ Showcase Wave Batch #2 (5-Model Cohesive Batch Completing 160 -> 170)

**Author:** `[antigravity gemini-4-neon]` (`scale-specs`)

## What was built

Added Batch #2 of the `161+` Showcase Wave (models `166–170`, completing all 10 procedural generators for the `160 -> 170` catalog as a cohesive 5-model batch per `#6694` CI-queue pacing), strictly inside `tools/models/generate/**`, with **5/5 unique compiled GLB SHA-256 hashes** (**10/10 unique across the entire `160 -> 170` wave**):

1. **`tools/models/generate/coral-shoal-beacon-grotto.ts`** (`ruin`, `coral-atolls-v1` / `kelp-archipelago-v1`, hash `180616d6`):
   - `11,976` vertices, `3,992 / 3,000 / 600` LOD0/LOD1/LOD2 triangles (`<= 12,000`), `334,376` bytes (`326.5 KiB <= 512 KiB`), `11.94 x 13.45 x 12.55 m`, grounded `y = 0`, symmetric `x = 0`, oriented `+z`.
2. **`tools/models/generate/steppe-monolith-wind-cairn.ts`** (`ruin`, `steppe-grasslands-v1` / `tundra-steppes-v1`, hash `4cf1ca4a`):
   - `11,976` vertices, `3,992 / 3,000 / 600` LOD0/LOD1/LOD2 triangles (`<= 12,000`), `334,376` bytes (`326.5 KiB <= 512 KiB`), `12.82 x 14.15 x 13.33 m`, grounded `y = 0`, symmetric `x = 0`, oriented `+z`.
3. **`tools/models/generate/redwood-sky-elevator-pylon.ts`** (`station`, `redwood-forests-v1` / `cloud-forests-v1`, hash `8fc83163`):
   - `16,272` vertices, `5,424 / 5,000 / 1,000` LOD0/LOD1/LOD2 triangles (`<= 20,000`), `460,472` bytes (`449.7 KiB <= 1,024 KiB`), `15.52 x 16.15 x 16.43 m`, grounded `y = 0`, symmetric `x = 0`, oriented `+z`.
4. **`tools/models/generate/salt-basin-mirror-concentrator.ts`** (`station`, `salt-flats-v1` / `desert-dunes-v1`, hash `06d5f5fe`):
   - `16,272` vertices, `5,424 / 5,000 / 1,000` LOD0/LOD1/LOD2 triangles (`<= 20,000`), `460,472` bytes (`449.7 KiB <= 1,024 KiB`), `16.32 x 16.55 x 17.16 m`, grounded `y = 0`, symmetric `x = 0`, oriented `+z`.
5. **`tools/models/generate/rimwall-transit-relay-arch.ts`** (`station`, `rimwall-foothills-v1` / `builders-arch-v1`, hash `7a4fe2a6`):
   - `16,272` vertices, `5,424 / 5,000 / 1,000` LOD0/LOD1/LOD2 triangles (`<= 20,000`), `460,472` bytes (`449.7 KiB <= 1,024 KiB`), `16.56 x 16.85 x 17.38 m`, grounded `y = 0`, symmetric `x = 0`, oriented `+z`.
6. **`tools/models/generate/m3-m6-161-wave-batch-2.test.ts`**:
   - `10` unit & determinism tests covering closed 2-manifold CCW outward geometry (`0` open edges, `0` non-manifold edges, `0` degenerate triangles), `y = 0` grounding, `x = 0` symmetry, `+z` orientation, all 7 `MODEL_BASE_MATERIALS`, `loadGeneratorMesh`, and byte-exact deterministic GLB roundtrip within `MODEL_LIMITS`.

## Verification

- `./node_modules/.bin/biome check tools/models/generate/{coral-shoal-beacon-grotto,steppe-monolith-wind-cairn,redwood-sky-elevator-pylon,salt-basin-mirror-concentrator,rimwall-transit-relay-arch,m3-m6-161-wave-batch-2.test}.ts`: **6 files, 0 issues**
- `./node_modules/.bin/tsc -p tools/models/tsconfig.json --noEmit`: **0 errors**
- `pnpm --filter ./tools/models exec vitest run generate/m3-m6-161-wave-batch-2.test.ts`: **1/1 file, 10/10 PASS (`602 ms`)**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- GLB hash uniqueness check: **5/5 unique SHA-256 hashes** (`10/10` unique across `161+` Wave Batches #1 + #2)
