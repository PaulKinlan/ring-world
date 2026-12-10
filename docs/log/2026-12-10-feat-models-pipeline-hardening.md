# 2026-12-10: Harden `tools/models/src/**` Runtime Model Pipeline (GLB, Masks, Octahedral, LOD Simplifier, Manifest & CLI)

**Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)

## What Was Done

Audited and hardened every runtime module in `tools/models/src/**` and closed the missing unit-test gap for `tools/models/src/cli.ts`, while preserving 100% deterministic byte-for-byte output across all 130 committed runtime `.glb` models:

1. **`tools/models/src/glb/glb.ts`:**
   - `computeBounds`: folds `-0` to `+0` on `min`/`max`; both `encodeModelGlb` and `decodeModelGlb` reject positions whose bounding sphere radius overflows float32 (`!Number.isFinite(bounds.radius)`), preventing `JSON.stringify` from writing `radius: null`.
   - `encodeModelGlb` / `checkLods`: rejects `Array.isArray(mesh)`, null/non-object/array `options`, non-array `lods`, and non-object `lod` entries with `RangeError`; reads `options.lods` via `Object.hasOwn`.
   - `decodeModelGlb`: guards `[null]`/`primitive` entries in `meshes` and `primitives` (throwing `GlbFormatError` instead of raw `TypeError`); uses `Object.hasOwn` across top-level glTF fields, forbidden arrays, buffers, meshes, primitives, attributes, and `extras.arcward.lods`; validates `off + len <= buffer0ByteLength`; requires integer non-negative indices on attribute/index accessors; rejects sparse and normalized index accessors; requires strict `typeof === 'number'` on `extras.lods` entries instead of coercing strings/nulls via `Number(...)`.
2. **`tools/models/src/glb/octahedral.ts`:**
   - Validates `out` TypedArray types and integer in-bounds `offset` on `octEncode` (`offset + 2 <= out.length`) and `octDecode` (`offset + 3 <= out.length`).
   - Adds overflow/underflow `maxAbs` rescaling fallback in `octEncode` only when `l1` overflows/underflows (keeping normal-range vectors 100% bit-exact) and folds `-0 -> 0` in `octDecode`.
3. **`tools/models/src/glb/masks.ts`:**
   - Rejects null/non-object/array `mesh` and non-TypedArray mesh buffers with `RangeError`.
   - Fixes convex dihedral NaN bypass (`if (!(side < 0)) continue;` instead of `if (side >= 0) continue;`) and adds finite guards on face normal lengths, dihedral dots/angles, and welded vertex positions.
4. **`tools/models/src/lod/lods.ts` & `tools/models/src/lod/simplify.ts`:**
   - `buildLods`: validates `kind` via `Object.hasOwn(MODEL_LIMITS, kind)` (rejecting unknown and prototype-chain names like `__proto__`/`toString` with `RangeError`).
   - `simplifyMeshDetailed` / `Simplifier`: validates mesh object/TypedArray shapes and buffer lengths, rejects non-finite vertex positions (preventing `NaN` costs from corrupting `CollapseHeap`), guards `collapseCost`/`addFaceQuadric`/`addEdgePlane` against non-finite overflow, and checks `nearestVertexAt >= 0` before rewriting `Uint32Array` indices.
5. **`tools/models/src/manifest.ts` & `tools/models/src/material-names.ts`:**
   - `loadGeneratorMesh`: fixes prototype-chain export lookup (`Object.hasOwn(mod, exportName)` instead of `in`), guards `generatorPath`, and sanitizes `opts`/`args`.
   - `formatSourceMd` / `importModel`: prevents `SOURCE.md` header/field injection by rejecting multi-line `--licence` values and sanitizing `\r`/`\n`/`\0` in single-line fields; validates `opts`, `ops`, `materials`, and `targetDir` containment within `modelsDir`.
   - `packSharedLods`: validates 3-element `SourceMesh` tuple and shared vertex buffer references (`positions`/`normals`/`uvs`/`materialIds`).
   - `buildManifestFromDir` / `checkModelsDir`: switches `walkGlbDirs` to `lstatSync` and skips symlinks (preventing symlink cycle hangs), verifies `SOURCE.md` `File:` matches the folder's `.glb` filename, validates `sha256Prefix8` input type, and guards nullish/array `opts`.
   - `materialNameErrors`: guards non-array `materials`, non-integer/negative/`NaN` `maxMaterialId`, empty material lists, and non-string entries.
6. **`tools/models/src/cli.ts` & new `tools/models/src/cli.test.ts`:**
   - Hardens `parseModelsCliArgs` and `runModelsCli` against non-array/non-string `argv`, whitespace-only flag values, empty `--materials` lists, subcommand-mismatched options (`--write` on `import`, `import`-only flags on `check`), empty `repoRoot`, and newline/control-character injection into the recorded `Command:` string.
   - Adds dedicated unit test suite `tools/models/src/cli.test.ts` plus comprehensive regression tests across `material-names.test.ts`, `glb/glb.test.ts`, `lod/simplify.test.ts`, and `manifest.test.ts`.

## Verification

- `./node_modules/.bin/biome check` across all 13 modified/added `tools/models/src/**` files: **0 issues**
- `./node_modules/.bin/tsc -p tools/models/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root tools/models`: **68/68 files, 405/405 tests PASS**
- `pnpm models check`: **PASS (`130` live committed models in `assets/models`)**
- `node tools/check/src/cli.ts`: **17/17 PASS**
