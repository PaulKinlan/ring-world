# 2026-12-09 — fix-1977-content-guards

**Agent:** `m2-world` (`[antigravity gemini-4-neon]`)
**Issue:** `#1977`
**Branch:** `antigravity/fix-1977-content-guards`

## Summary

Hardened `@arcward/content` schema checking and folder-scan loaders (`packages/content/src/{schema-check.ts,load.ts,life/load.ts,water/load.ts}`) against crash, stack-overflow, sparse-array bypass, non-deterministic sorting, prototype-inheritance, and malformed-reference edge cases:

1. **`packages/content/src/schema-check.ts`**:
   - Track visited `$ref` chains per value node in `checkSchema()` so cyclic `$ref` definitions return a structured error instead of overflowing the call stack (`RangeError`), while preserving support for valid recursive object/array schemas.
   - Require `#/$defs/` prefix on `$ref` targets instead of silently stripping it only when present.
   - Guard `schema.additionalProperties !== null` (previously `typeof null === 'object'` threw `TypeError: Cannot read properties of null (reading '$ref')`).
   - Replace `value.forEach(...)` with an indexed `for` loop on arrays so sparse array holes (`[1, , 3]`) cannot silently bypass `items` schema validation.
   - Safely format non-JSON-serializable values (BigInt / circular objects) in `enum` mismatch errors via `safeFormatValue()`.
   - Validate that `properties` and `$defs` are plain objects in `assertSupported()` instead of throwing raw `TypeError` from `Object.entries(null)`.
2. **`packages/content/src/load.ts`**:
   - Fix `byId()` strict weak ordering and deterministic file tie-breaking on non-finite (`NaN`/`Infinity`) and mixed numeric/string IDs.
   - Guard `rel(a, b)` against `b === 0` or non-finite values so `0 / 0 = NaN` cannot bypass relative tolerance checks.
   - Use `prev !== undefined` for duplicate ID detection (empty `""` filename key no longer skipped), `Object.hasOwn()` in `unwrap`/`idOf`/`key` lookups, and NaN-safe `!(Math.max(...) > 0)` in `atmosphereProfile` RGB checks.
3. **`packages/content/src/life/load.ts` & `packages/content/src/water/load.ts`**:
   - Guard malformed (`null`/non-object) `refs.provinceStyles` and `refs.materials` entries in `validatePlantSpecies()` (matching `water/load.ts`, eliminating `TypeError: Cannot read properties of null`).
   - Use `prev !== undefined` for duplicate id/key detection and `Object.hasOwn()` in `unwrap`/`idOf`/`keyOf`.

## Verification

- **TDD before fix:** `pnpm --filter @arcward/content test` failed 6/52 tests reproducing stack overflow on cyclic `$ref`, `TypeError` on `additionalProperties: null`, non-deterministic `byId` sort order, prototype `default` hijack, `TypeError` on null `refs` in `validatePlantSpecies`, and missed empty-filename duplicate water keys.
- **After fix:**
  - `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
  - `pnpm --filter @arcward/content typecheck`: PASS (`tsc --noEmit -p tsconfig.json`, 0 errors).
  - `pnpm exec biome check packages/content/src/`: PASS (62 files, 0 issues).
  - `pnpm --filter @arcward/content test`: PASS (4/4 test files, 52/52 tests).
