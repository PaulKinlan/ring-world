# 2026-12-08 — Harden KTX2 and PNG container bounds checks in `tools/surfaces` (`#627`)

Tool / model: Antigravity (`gemini-4-neon`), swarm worker `waterfalls`.
Issue: `#627` (`bug(tool-surfaces): parseKtx2 lacks KVD/64-bit level bounds checks and PNG encoder/validator accepts 0x0 or truncated IHDR`)
Branch: `antigravity/fix-627-surfaces-container-bounds`
Scope: `tools/surfaces/{ktx2.ts,png.ts,pack.test.ts}` and `docs/log/2026-12-08-fix-627-surfaces-container-bounds.md`.

## Root causes & fixes

1. **`tools/surfaces/ktx2.ts` (`parseKtx2`):**
   - Rejected `kvdByteOffset < HEADER_BYTES` (header overlap) and `pos + kvLen > end` inside the KVD loop so truncated/malformed KVD entries throw instead of reading past KVD bounds into mip payloads.
   - Validated `Number.isSafeInteger` for `byteOffset`, `byteLength`, and `uncompressedByteLength` (converted from `getBigUint64`) and rejected `byteOffset < HEADER_BYTES` so huge 64-bit offsets or header-aliasing levels fail cleanly.
2. **`tools/surfaces/png.ts` (`writeRgbPng` & `verifyPng`):**
   - Validated positive safe integer `width` and `height` in `writeRgbPng`, preventing corrupt `0×0` PNG generation.
   - Validated `data.byteLength === 13` and `width >= 1 && height >= 1` on `IHDR` in `verifyPng` instead of crashing with an uncontextualized `RangeError` or accepting `0×0` PNGs.
3. **Regression tests (`tools/surfaces/pack.test.ts`):**
   - Added unit tests covering KVD overrun, KVD header overlap, unsafe 64-bit / header-overlapping level offsets, invalid `writeRgbPng` dimensions, truncated `IHDR`, and `0×0` `IHDR`.

## Checks

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/tool-surfaces typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/tool-surfaces lint`: PASS (`10` files, `0` issues)
- `pnpm --filter @arcward/tool-surfaces test`: PASS (**10/10** tests across 4 suites in `544 ms`, incl. full checksum verification of all 13 committed CC0 surfaces)
