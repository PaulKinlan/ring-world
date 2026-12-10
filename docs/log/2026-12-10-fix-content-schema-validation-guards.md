# 2026-12-10 — `@arcward/content` Schema Pattern Cache, Cyclic-Value Protection, Cross-Platform Paths & Malformed-Entry Guards

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/fix-content-schema-validation-guards`
- **Scope:** `packages/content/src/{schema-check.ts,load.ts,water/load.ts,life/load.ts,content.test.ts,water/water.test.ts}`

## What changed

1. **Schema checker hardening & bounded regex caching (`packages/content/src/schema-check.ts`):**
   - Added a bounded `PATTERN_CACHE` (`<= 256` entries) via `compilePattern` so `checkSchema` avoids recompiling `new RegExp(schema.pattern)` on every validated string and reports an issue instead of throwing an uncaught `SyntaxError` on invalid or non-string patterns.
   - Replaced `JSON.stringify(schema.enum)` with `safeFormatValue(schema.enum)` and guarded `Array.isArray(schema.enum)` / `Array.isArray(schema.required)` so BigInt/cyclic `enum` schemas never throw `TypeError`.
   - Added ancestor-cycle tracking (`seenValues: Set<object>`) across object and array traversal so cyclic JS values report `cyclic value` instead of overflowing the call stack while preserving DAG-shared non-cyclic references.
2. **Cross-platform paths & malformed-entry guards (`packages/content/src/load.ts`, `water/load.ts`, `life/load.ts`):**
   - Updated `baseName(file)` across all three loaders to guard non-strings and split on `/[/\\]/` so Windows-style paths match ids/keys cleanly.
   - Guarded `validateContent`, `validateWaterLooks`, and `validatePlantSpecies` against nullish/malformed entries in `files`, derived `materialKeys`/`starClassIds` directly from validated `content.files.*`, guarded missing `loaded.byKey` maps in `validateWaterLooks` and `resolveWaterLook`, and guarded `formatIssues` against non-array inputs.

## Verification & measurements

- `./node_modules/.bin/biome check packages/content/src/` — `65` files, `0` errors
- `./node_modules/.bin/tsc -p packages/content/tsconfig.json --noEmit` — `0` errors
- `node tools/check/src/cli.ts` — `17/17` repo checks PASS
- `./node_modules/.bin/vitest run --root packages/content` — `5/5` files, `55/55 PASS` (`312 ms`)
