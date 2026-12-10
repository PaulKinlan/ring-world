# 2026-12-10: Add 5-Model `181+` Showcase Wave Batch #1 (`tools/models/generate/**`)

**Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)

## What Was Done

Added 5 cohesive, architecturally distinct M3–M6 procedural 3D model generators (`2` ruins + `3` stations) for `181+` Showcase Wave Batch #1, each producing closed 2-manifold CCW outward geometry grounded at `y = 0`, symmetric across `x = 0`, oriented toward `+z`, using all 7 `MODEL_BASE_MATERIALS`, and compiling deterministically within `MODEL_LIMITS`:

| Generator (`tools/models/generate/`) | Kind | Dimensions (`W × H × D`) | Compiled GLB Bytes | GLB SHA-256 (8) |
| --- | --- | --- | --- | --- |
| `geyser-sinter-bath-shrine.ts` | `ruin` | `11.4 × 12.8 × 12.2 m` | `274,140 B` | `505a993a` |
| `karst-sinkhole-sky-well.ts` | `ruin` | `12.6 × 11.6 × 13.4 m` | `218,016 B` | `8ca48126` |
| `polar-icecap-seismic-array.ts` | `station` | `15.2 × 19.4 × 16.0 m` | `276,192 B` | `7a5b5bf0` |
| `canyon-sunmirror-relay-hub.ts` | `station` | `14.4 × 20.6 × 15.2 m` | `243,600 B` | `870c7188` |
| `orbital-spin-ferry-pier.ts` | `station` | `16.8 × 18.2 × 17.6 m` | `197,556 B` | `145a95c6` |

## Verification

- `./node_modules/.bin/biome check` (`6` generator/test files): **0 issues**
- `./node_modules/.bin/tsc -p tools/models/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root tools/models generate/m3-m6-181-wave-batch-1.test.ts`: **11/11 PASS (`454 ms`)** (`openEdges === 0`, `nonManifoldEdges === 0`, `degenerateTris === 0`, `5/5` unique compiled GLB SHA-256 hashes)
- `node tools/check/src/cli.ts`: **17/17 PASS**
