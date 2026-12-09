# 2026-12-09 — Harden `@arcward/tool-surfaces` BC5/KTX2/PNG codecs & library verifier

- **Tool / model:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/fix-tools-surfaces-codec-guards`

## What changed

1. **`tools/surfaces/ktx2.ts`**
   - Guarded `writeKtx2()` against nullish options, `width`/`height > 0xffff_ffff` (preventing uint32 header wrap), non-array/empty/non-`Uint8Array` levels, unsupported `supercompression` schemes, non-record metadata, and empty or NUL-containing (`\0`) KVD keys/values.
   - Hardened `parseKtx2()` against non-`Uint8Array` inputs, DFD/KVD/level offsets overlapping the header or level index (`< HEADER_BYTES + levelCount * 24`), `__proto__` KVD prototype pollution (via `Object.defineProperty`), and ZLIB zip-bomb inflation (`MAX_KTX2_UNCOMPRESSED_LEVEL_BYTES = 256 MiB` + `inflateSync(..., { maxOutputLength })`).
2. **`tools/surfaces/png.ts`**
   - Guarded `writeRgbPng()` against non-`Uint8Array` pixel buffers and dimensions exceeding PNG spec max (`0x7fff_ffff`).
   - Hardened `verifyPng()` to require `IHDR` as the first chunk (`pos === 8`), reject duplicate `IHDR` chunks, reject `IDAT` before `IHDR`, reject non-empty `IEND` chunks, and reject trailing bytes after `IEND`.
3. **`tools/surfaces/bc5.ts`**
   - Guarded `reconstructNormalZByte()` against non-finite inputs (returning neutral `255` instead of `NaN`).
   - Validated buffer types, offsets, and positive integer dimensions (`<= 65_536`) across `decodeBc4Block()`, `encodeBc4Block()`, `encodeBc5Mip()`, and `decodeBc5Mip()`, and sanitized nullish/non-finite/negative `Bc4RdoOptions` via `sanitizeRdoOptions()`.
   - Required safe power-of-two integer `size` (`[1, 65_536]`, preventing signed 32-bit `>> 1` overflow on `2**31` and fractional/non-pow2 truncation) and input plane lengths in `generateScalarMipChain()` and `generateNormalMipChain()`.
4. **`tools/surfaces/pack.ts`**
   - Guarded `computeChannelStats()` against nullish/non-`Uint8Array` inputs.
   - Hardened `packSurfacePlanes()` to require safe power-of-two integer `size` (`>= 8`, closing the `8.5 & 7.5 === 0` bitwise float bypass and `2**32` wrap), non-empty NUL-free `id`, and valid plane buffer lengths.
   - Hardened `verifyPackedLibrary()` to reject manifest path traversal (`resolveContainedPath()` keeping `ref.path` strictly inside `outDir`) and return structured `errors[]` entries on malformed manifest JSON, missing fields/totals, or corrupt KTX2/PNG files instead of throwing.
5. **`tools/surfaces/pack.test.ts`**
   - Added comprehensive TDD regression tests for all codec, parser, structural PNG, ZLIB zip-bomb, `__proto__`, float power-of-two, path traversal, and corrupt-manifest guards while verifying all 13 committed CC0 surfaces on disk.

## Checks & measurements

- `node tools/check/src/cli.ts`: PASS (layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports)
- `pnpm --filter @arcward/tool-surfaces exec tsc --noEmit`: PASS
- `pnpm exec biome check tools/surfaces`: PASS (10 files, 0 issues)
- `pnpm --filter @arcward/tool-surfaces test`: PASS (**4/4 suites, 13/13 tests PASS**, `~565 ms`, including full checksum/KTX2/PNG/budget verification of all 13 committed CC0 surfaces in `assets/surfaces`).
