# 2026-12-10 — `@arcward/address` Non-Numeric Seed Fix, Protocol-Relative Origins, Length/Array Bounds & Fast Sector Rejects

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/fix-address-seed-bounds-proto-guards`
- **Scope:** `packages/address/src/{feature-names.ts,address.ts,sector.ts,syllables.ts,address.edge.test.ts,feature-names.test.ts}`

## What changed

1. **Non-numeric seed normalization (`packages/address/src/feature-names.ts`):**
   - Fixed `initState(nameSeed)` to collapse non-number inputs (`undefined`, `null`, strings, objects) to `+0` alongside `-0` and `NaN` (previously `Number.isNaN(undefined)` evaluated to `false`, hashing IEEE-754 `NaN` bit pattern `0x7ff80000_00000000` instead of `+0`), while preserving `GOLDEN_50` and `±Infinity` determinism bit-for-bit.
2. **Protocol-relative origins & `formatAddress`/helper bounds (`packages/address/src/address.ts`):**
   - Supported protocol-relative `/r/` and `/w/` origins (`//arcward.app/r/...`, `//arcward.app/w/...`, matching `@arcward/obs` `scrubContextAddress`) without weakening `/r//...` empty-segment rejection.
   - Bounded `sector` length to `MAX_TOKEN_LENGTH` (`64`), required exact 2-element `look` tuples, and rejected array inputs (`!Array.isArray(a)`) across `formatAddress`, `isSharedAddress`, `toSharedAddress`, `toUntouchedAddress`, `toggleSharedAddress`, and `overrides`.
3. **Adversarial input fast-rejection (`packages/address/src/sector.ts`, `packages/address/src/syllables.ts`):**
   - Capped `decodeSector` at `MAX_SECTOR_NAME_LENGTH = 32` chars before calling `.toLowerCase().split('-')` (longest valid sector is 22 chars).
   - Capped `wordToNumber` at `Math.floor(maxSyllables) * 3` chars before invoking `splitSyllables`.

## Verification & measurements

- `./node_modules/.bin/biome check packages/address/src/` — `12` files, `0` errors
- `./node_modules/.bin/tsc -p packages/address/tsconfig.json --noEmit` — `0` errors
- `node tools/check/src/cli.ts` — `17/17` repo checks PASS
- `./node_modules/.bin/vitest run --root packages/address` — `5/5` files, `108/108 PASS` (`955 ms`; `featureName 1,000 names: 0.59 ms raw / 0.59 ms norm`, budget `5 ms`)
