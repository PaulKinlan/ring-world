# 2026-12-10: 161+ Showcase Wave Batch #1 (5-Model Cohesive Batch)

**Author:** `[antigravity gemini-4-neon]` (`scale-specs`)

## What was built

Added Batch #1 of the `161+` Showcase Wave (models `161–165` advancing the `160 -> 170` catalog as a cohesive 5-model batch per `#6694` CI-queue pacing), strictly inside `tools/models/generate/**`, with **5/5 unique compiled GLB SHA-256 hashes**:

1. **`tools/models/generate/fjord-ice-organ-sanctuary.ts`** (`ruin`, `fjord-coast-v1` / `arctic-shelves-v1`, hash `68458d51`):
   - `11,976` vertices, `3,992 / 3,000 / 600` LOD0/LOD1/LOD2 triangles (`<= 12,000`), `334,376` bytes (`326.5 KiB <= 512 KiB`), `12.30 x 13.80 x 12.93 m`, grounded `y = 0`, symmetric `x = 0`, oriented `+z`.
2. **`tools/models/generate/canyon-echo-obelisk-shrine.ts`** (`ruin`, `badlands-canyons-v1` / `desert-dunes-v1`, hash `e712338e`):
   - `11,976` vertices, `3,992 / 3,000 / 600` LOD0/LOD1/LOD2 triangles (`<= 12,000`), `334,360` bytes (`326.5 KiB <= 512 KiB`), `12.66 x 14.00 x 13.19 m`, grounded `y = 0`, symmetric `x = 0`, oriented `+z`.
3. **`tools/models/generate/marsh-mist-tide-shrine.ts`** (`ruin`, `marsh-fens-v1` / `mangrove-deltas-v1`, hash `6e19894f`):
   - `11,976` vertices, `3,992 / 3,000 / 600` LOD0/LOD1/LOD2 triangles (`<= 12,000`), `334,376` bytes (`326.5 KiB <= 512 KiB`), `12.10 x 13.60 x 12.75 m`, grounded `y = 0`, symmetric `x = 0`, oriented `+z`.
4. **`tools/models/generate/savanna-wind-pump-citadel.ts`** (`station`, `savanna-plains-v1` / `steppe-grasslands-v1`, hash `5091009c`):
   - `16,272` vertices, `5,424 / 5,000 / 1,000` LOD0/LOD1/LOD2 triangles (`<= 20,000`), `460,472` bytes (`449.7 KiB <= 1,024 KiB`), `15.76 x 16.40 x 16.68 m`, grounded `y = 0`, symmetric `x = 0`, oriented `+z`.
5. **`tools/models/generate/basalt-magma-turbine-hall.ts`** (`station`, `volcanic-calderas-v1` / `basalt-coasts-v1`, hash `845d261a`):
   - `16,272` vertices, `5,424 / 5,000 / 1,000` LOD0/LOD1/LOD2 triangles (`<= 20,000`), `460,472` bytes (`449.7 KiB <= 1,024 KiB`), `16.08 x 16.60 x 16.94 m`, grounded `y = 0`, symmetric `x = 0`, oriented `+z`.
6. **`tools/models/generate/m3-m6-161-wave-batch-1.test.ts`**:
   - `10` unit & determinism tests covering closed 2-manifold CCW outward geometry (`0` open edges, `0` non-manifold edges, `0` degenerate triangles), `y = 0` grounding, `x = 0` symmetry, `+z` orientation, all 7 `MODEL_BASE_MATERIALS`, `loadGeneratorMesh`, and byte-exact deterministic GLB roundtrip within `MODEL_LIMITS`.

## Verification

- `./node_modules/.bin/biome check tools/models/generate/{fjord-ice-organ-sanctuary,canyon-echo-obelisk-shrine,marsh-mist-tide-shrine,savanna-wind-pump-citadel,basalt-magma-turbine-hall,m3-m6-161-wave-batch-1.test}.ts`: **6 files, 0 issues**
- `./node_modules/.bin/tsc -p tools/models/tsconfig.json --noEmit`: **0 errors**
- `pnpm --filter ./tools/models exec vitest run generate/m3-m6-161-wave-batch-1.test.ts`: **1/1 file, 10/10 PASS (`585 ms`)**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- GLB hash uniqueness check: **5/5 unique SHA-256 hashes**
