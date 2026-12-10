# 2026-12-10: 171+ Showcase Wave Batch #1 (5-Model Cohesive Batch Advancing 170 -> 180)

**Author:** `[antigravity gemini-4-neon]` (`scale-specs`)

## What was built

Added Batch #1 of the `171+` Showcase Wave (models `171–175` advancing the `170 -> 180` catalog as a cohesive 5-model batch per `#6694` CI-queue pacing), strictly inside `tools/models/generate/**`, with **5/5 unique compiled GLB SHA-256 hashes**:

1. **`tools/models/generate/glacier-serac-lantern-spire.ts`** (`ruin`, `glacier-valleys-v1` / `arctic-shelves-v1`, hash `e4870a9b`):
   - `11,976` vertices, `3,992 / 3,000 / 600` LOD0/LOD1/LOD2 triangles (`<= 12,000`), `334,376` bytes (`326.5 KiB <= 512 KiB`), `11.70 x 13.35 x 12.34 m`, grounded `y = 0`, symmetric `x = 0`, oriented `+z`.
2. **`tools/models/generate/karst-sinkhole-echo-bell.ts`** (`ruin`, `karst-sinks-v1` / `caves-v1`, hash `b5dbe388`):
   - `11,976` vertices, `3,992 / 3,000 / 600` LOD0/LOD1/LOD2 triangles (`<= 12,000`), `334,376` bytes (`326.5 KiB <= 512 KiB`), `12.52 x 13.95 x 13.04 m`, grounded `y = 0`, symmetric `x = 0`, oriented `+z`.
3. **`tools/models/generate/volcanic-ash-monolith-cairn.ts`** (`ruin`, `volcanic-calderas-v1` / `obsidian-steppe-v1`, hash `51940948`):
   - `11,976` vertices, `3,992 / 3,000 / 600` LOD0/LOD1/LOD2 triangles (`<= 12,000`), `334,364` bytes (`326.5 KiB <= 512 KiB`), `13.02 x 14.25 x 13.54 m`, grounded `y = 0`, symmetric `x = 0`, oriented `+z`.
4. **`tools/models/generate/mangrove-tide-gate-hub.ts`** (`station`, `mangrove-deltas-v1` / `marsh-fens-v1`, hash `66d69033`):
   - `16,272` vertices, `5,424 / 5,000 / 1,000` LOD0/LOD1/LOD2 triangles (`<= 20,000`), `460,472` bytes (`449.7 KiB <= 1,024 KiB`), `15.28 x 16.05 x 16.17 m`, grounded `y = 0`, symmetric `x = 0`, oriented `+z`.
5. **`tools/models/generate/oneill-sunline-mirror-mast.ts`** (`station`, `oneill-banded-v1` / `orbital-ring-v1`, hash `eb239a45`):
   - `16,272` vertices, `5,424 / 5,000 / 1,000` LOD0/LOD1/LOD2 triangles (`<= 20,000`), `460,476` bytes (`449.7 KiB <= 1,024 KiB`), `16.80 x 17.05 x 17.60 m`, grounded `y = 0`, symmetric `x = 0`, oriented `+z`.
6. **`tools/models/generate/m3-m6-171-wave-batch-1.test.ts`**:
   - `10` unit & determinism tests covering closed 2-manifold CCW outward geometry (`0` open edges, `0` non-manifold edges, `0` degenerate triangles), `y = 0` grounding, `x = 0` symmetry, `+z` orientation, all 7 `MODEL_BASE_MATERIALS`, `loadGeneratorMesh`, and byte-exact deterministic GLB roundtrip within `MODEL_LIMITS`.

## Verification

- `./node_modules/.bin/biome check tools/models/generate/{glacier-serac-lantern-spire,karst-sinkhole-echo-bell,volcanic-ash-monolith-cairn,mangrove-tide-gate-hub,oneill-sunline-mirror-mast,m3-m6-171-wave-batch-1.test}.ts`: **6 files, 0 issues**
- `./node_modules/.bin/tsc -p tools/models/tsconfig.json --noEmit`: **0 errors**
- `pnpm --filter ./tools/models exec vitest run generate/m3-m6-171-wave-batch-1.test.ts`: **1/1 file, 10/10 PASS (`632 ms`)**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- GLB hash uniqueness check: **5/5 unique SHA-256 hashes**
