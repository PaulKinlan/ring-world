# 2026-12-09 — Harden `tools/models` GLB Decoder Bounds, Octahedral/Mask Guards, CLI & Manifest Hash Checks

- **Agent / Model:** `antigravity gemini-4-neon` (swarm worker `testkit-fix`)
- **Branch:** `antigravity/fix-tools-models-glb-guards`

## Summary of Changes

Strictly scoped to `tools/models/src/{glb/{glb,masks,octahedral,glb.test}.ts,cli.ts,manifest.ts,manifest.test.ts}`:

1. **`tools/models/src/glb/glb.ts`**
   - Hardened `decodeModelGlb()` input validation (`Uint8Array | ArrayBuffer` throws `GlbFormatError` instead of raw `TypeError`), 4-byte JSON chunk alignment, `buffers[0].byteLength` integer/non-negative/range validation, `bufferView` non-negative integer `byteOffset`/`byteLength` bounds checks (closing negative/`NaN` offsets & missing `byteLength` bypassing `off + len > binLength` and causing raw `RangeError` or OOM), and exact non-negative aligned `ia.byteOffset` validation (removing int32 `| 0` truncation).
   - Hardened `encodeModelGlb()` against nullish `mesh` / `masks` / non-TypedArray inputs (`RangeError`) and switched `computeBounds()` to `Math.hypot()`.
2. **`tools/models/src/glb/octahedral.ts`**
   - Guarded non-finite `(x, y, z)` in `octEncode()` (preventing `Infinity / Infinity = NaN` corruption) and non-finite / out-of-range `ex`/`ey` in `octDecode()` (clamped `[-1, 1]`).
3. **`tools/models/src/glb/masks.ts`**
   - Used `Math.floor(p.length / 3)`, skipped triangles with out-of-range vertex indices (`>= vertexCount`), guarded non-finite normals poisoning AO to `NaN` (`0`), and guarded `toByte(NaN)`.
4. **`tools/models/src/cli.ts` & `tools/models/src/manifest.ts`**
   - Rejected missing values for `--id`, `--kind`, `--licence`/`--license`, `--export`, `--materials`, and `--dir`/`--out` in `parseModelsCliArgs()`.
   - Tightened `.glb` hash check from `.includes(`.${hash8}.glb`)` to `.endsWith(`.${hash8}.glb`)`, made `.glb` source extension check case-insensitive, and guarded non-string `text` in `parseSourceMd()`.
5. **Tests**
   - Added regression tests in `tools/models/src/glb/glb.test.ts` and `tools/models/src/manifest.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm exec biome check tools/models/src`: PASS (`14` files, `0` issues)
- `pnpm --filter @arcward/tool-models exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/tool-models exec vitest run`: **5/5 files, 99/99 tests PASS** (`4.12 s`)
- `pnpm models check`: PASS (`9` models in `assets/models`)
