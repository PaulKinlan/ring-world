# Session Log — 2026-12-09 — Fix #1992: `@arcward/address` Input Guards

- **Agent / Model:** `m2-craft` (`antigravity gemini-4-neon`)
- **Issue:** `#1992`
- **Branch:** `antigravity/fix-1992-address-guards`
- **Scope:** Strictly `packages/address/src/{address.ts,sector.ts,names.ts,syllables.ts,address.edge.test.ts}` + this session log.

## Summary of Changes
1. **`packages/address/src/address.ts`**:
   - Guarded `parseAddress()` against non-string inputs (returning `{ error }` instead of throwing `TypeError`).
   - Guarded `formatAddress()` against nullish/non-object `a` (`RangeError`), missing/null `a.overrides`, non-array or non-string entries in `a.flags`, non-array `a.look`, and non-string `sector`/`gen`/`ringClass`/`starClass`/`light` fields.
2. **`packages/address/src/sector.ts` & `names.ts`**:
   - Guarded `decodeSector(name)` against non-string inputs (`-> null`) and `normaliseRingName(input)` against non-string inputs (`-> ''`).
3. **`packages/address/src/syllables.ts`**:
   - Validated integer `d in [0, SYLLABLE_COUNT)` in `syllable(d)` (`RangeError` instead of emitting `'undefinedundefinedundefined'`).
   - Guarded `splitSyllables(word)` against non-string inputs (`-> null`).
   - Guarded `wordToNumber(word, maxSyllables)` against non-finite or `< 1` `maxSyllables`.
4. **`packages/address/src/address.edge.test.ts`**:
   - Added regression tests covering all malformed/non-string input cases.

## Verification & Measurements
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/address run typecheck`: PASS
- `biome check packages/address/src`: PASS (`0` issues)
- `pnpm --filter @arcward/address exec vitest run --project node`: all test files PASS.
