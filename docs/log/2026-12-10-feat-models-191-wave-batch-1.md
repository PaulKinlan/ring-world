# 2026-12-10: Add 5-Model `191+` Showcase Wave Batch #1 (`tools/models/generate/**`)

**Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)

## What Was Done

Added 5 cohesive, architecturally distinct M3–M6 procedural 3D model generators (`2` ruins + `3` stations) for `191+` Showcase Wave Batch #1 (models `191..195` toward 200), each producing closed 2-manifold CCW outward geometry grounded at `y = 0`, symmetric across `x = 0`, oriented toward `+z`, using all 7 `MODEL_BASE_MATERIALS`, and compiling deterministically within `MODEL_LIMITS`:

| Generator (`tools/models/generate/`) | Kind | Dimensions (`W × H × D`) | Compiled GLB Bytes | GLB SHA-256 (8) |
| --- | --- | --- | --- | --- |
| `salt-marsh-tide-sanctuary.ts` | `ruin` | `12.0 × 12.6 × 12.8 m` | `165,264 B` | `bb2cb642` |
| `volcanic-basalt-ash-obelisk.ts` | `ruin` | `11.2 × 15.0 × 12.0 m` | `147,440 B` | `fefb8b44` |
| `savanna-wind-pump-cistern.ts` | `station` | `14.6 × 18.8 × 15.4 m` | `259,392 B` | `4d09567a` |
| `coral-atoll-hydro-dock.ts` | `station` | `16.4 × 17.8 × 17.2 m` | `128,016 B` | `0ca66afd` |
| `oneill-endcap-sky-beacon.ts` | `station` | `15.8 × 21.2 × 16.4 m` | `241,572 B` | `f965d205` |

## Verification

- `./node_modules/.bin/biome check` (`6` generator/test files): **0 issues**
- `./node_modules/.bin/tsc -p tools/models/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root tools/models generate/m3-m6-191-wave-batch-1.test.ts`: **11/11 PASS (`342 ms`)** (`openEdges === 0`, `nonManifoldEdges === 0`, `degenerateTris === 0`, `5/5` unique compiled GLB SHA-256 hashes)
- `node tools/check/src/cli.ts`: **17/17 PASS**
