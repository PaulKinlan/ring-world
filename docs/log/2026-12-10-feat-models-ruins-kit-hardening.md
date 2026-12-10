# 2026-12-10: Harden Modular Ruin Kit Core & CPU Preview Rasteriser (`tools/models/generate/ruins/**`)

**Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)

## What Was Done

Hardened the modular procedural builder ruin kit (`tools/models/generate/ruins/{index,rng,mesh,preview}.ts`) while preserving 100% deterministic byte-for-byte geometry across all 4 piece kinds (`wall`, `tower`, `arch`, `plinth`) and all seeds:

1. **`tools/models/generate/ruins/index.ts`:**
   - Fixed prototype-chain lookup bypass in `buildRuinPiece` (`Object.hasOwn(BUILDERS, kind)` instead of raw `BUILDERS[kind]`) and added explicit unknown/prototype `kind` rejection in `ruinFootprint`.
   - Guarded `options` against nullish/array inputs (`safeOpts` + `Object.hasOwn(safeOpts, 'rubble')`).
2. **`tools/models/generate/ruins/rng.ts`:**
   - Hardened `rng.pick(items, weights)` against non-array `items`/`weights`, negative or non-finite weights, and non-positive weight sums (`RangeError`).
   - Guarded `noise1(seed, x)` against non-finite `x` (`NaN`/`Infinity` -> `0`).
3. **`tools/models/generate/ruins/mesh.ts`:**
   - Guarded `MeshBuilder.hexa` against non-array corners, non-object/array options, degenerate zero/non-finite edges, and negative/non-finite bevels.
   - Validated `MeshBuilder.prism` polygon ring length (`>= 3`) and matching `tops` array length (`RangeError`).
   - Hardened `unit()` normalizer in `finishMesh` to fall back to the face normal instead of producing `NaN` when summed normals cancel to zero.
4. **`tools/models/generate/ruins/preview.ts`:**
   - Guarded `norm()` against zero-length vectors (including pole elevations `+/- PI/2` clamped safely in `render`).
   - Replaced unguarded `ALBEDO[tri.mat]` lookup with `Object.hasOwn(ALBEDO, tri.mat)` + `DEFAULT_ALBEDO` fallback so non-ruin material ids never crash the preview rasteriser.
   - Validated `render(scene, opt)`, `sheet(images, w, h, cols, gap)`, and `encodePng(rgba, width, height)` arguments, bounds, and buffer sizes (`RangeError`), and handled empty scenes safely.

## Verification

- `./node_modules/.bin/biome check` (`5` touched files): **0 issues**
- `./node_modules/.bin/tsc -p tools/models/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root tools/models generate/ruins/ruins.test.ts src/manifest.test.ts`: **2/2 files, 36/36 PASS (`4.69 s`)**
- `node tools/check/src/cli.ts`: **17/17 PASS**
