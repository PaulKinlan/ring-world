# 2026-12-09 — `ringspec` hex16 negative-bigint, null spec/override, `spinFor` overflow & `logDistance` guards (#1953)

**Agent:** Antigravity (Gemini 4 Neon)  
**Branch:** `antigravity/fix-1953-ringspec-guards`  
**Issue:** #1953

## Root cause

1. **`packages/ringspec/src/key.ts`:**
   - `hex16(s)` used `s.toString(16).padStart(16, '0')`, formatting negative bigints like `-1n` as malformed `'00000000000000-1'` instead of unsigned 64-bit hex `'ffffffffffffffff'`.
   - `canonicalSpec()` and `ringKey()` threw `TypeError` on null/non-object `spec` or non-bigint `spec.seed` instead of descriptive `RangeError`.
2. **`packages/ringspec/src/generate.ts`:**
   - `ringSpecFromSeed()` crashed on `overrides = null` or non-bigint `seed` / non-string `name`, and `ringSpecFromName()` did not validate `typeof name === 'string'`.
   - `spinFor(radiusM, gravityG)` overflowed `gravityG * G0 * radiusM` to `Infinity` on huge finite inputs (`1e308`).
3. **`packages/ringspec/src/draw.ts`:**
   - `logDistance(v, r)` returned `NaN` for `v <= 0` or non-finite values.
4. **`packages/ringspec/src/validate.ts`:**
   - `specProblems(s)` threw `TypeError` when `s`, `s.star`, `s.light`, or `s.atmosphere` was null/missing.

## Fix

- Switched `hex16(s)` to `BigInt.asUintN(64, s).toString(16).padStart(16, '0')` (identical on all uint64 seeds, safe for negative/wide bigints) and validated `spec`/`spec.seed` in `key.ts`.
- Validated `seed`/`name`, defaulted null `overrides` to `{}`, and added factored `dsqrt(gravityG) * dsqrt(G0) * dsqrt(radiusM)` overflow fallback in `spinFor()` (preserving bit-exact fast path) in `generate.ts`.
- Guarded `logDistance()` against non-positive/non-finite inputs in `draw.ts`.
- Guarded missing/null `spec`/`star`/`light`/`atmosphere` in `validate.ts`.
- Added TDD regression tests in `packages/ringspec/src/ringspec.test.ts` (failed before patch, passed after).

## Verification

- `vitest run src/ringspec.test.ts src/golden.test.ts src/class-atmosphere.test.ts`: **3/3 files, 30/30 tests PASS** (`golden.test.ts` bit-exact).
- `node tools/check/src/cli.ts`, `@arcward/ringspec` `tsc --noEmit`, and `biome check` (`5` files, `0` issues).
