# 2026-12-10 — `@arcward/content` Schema, Loader, Physics & Entrypoint Hardening (Milestone #145)

Tool / model: `[antigravity gemini-4-neon]`
Branch: `antigravity/feat-content-loader-schema-physics-milestone-145`

## What I did

Hardened `@arcward/content` across schema validation, content/life/water loaders, physics helpers, and Node/workerd entrypoints (`packages/content/src/**`):

1. **JSON Schema Checker (`schema-check.ts`):**
   - Guarded `Object.hasOwn(schema, '$ref')` + `typeof ref === 'string'` so non-string or inherited `$ref` values report clean issues instead of throwing `TypeError`.
   - Guarded `root.$defs`, `schema.properties`, `schema.required`, `schema.additionalProperties` against arrays, non-objects, and prototype inheritance; guarded numeric bounds (`minItems`, `maxItems`, `minimum`, `exclusiveMinimum`, `maximum`, `minLength`) with `typeof === 'number' && Number.isFinite(...)`.
   - Hardened `safeFormatValue()` with a nested `try/catch` returning `'[unprintable]'` so cyclic null-prototype objects or custom throwing `toString()` never crash error formatting.

2. **Loaders & Validators (`load.ts`, `life/load.ts`, `water/load.ts`):**
   - Rejected array `modules`, array `LoadedContent`, array `content.files`, array entries, and array `refs` across `loadContent()`, `validateContent()`, `validatePlantSpecies()`, `validateWaterLooks()`, and `resolveWaterLook()`.
   - Enforced `Object.hasOwn` on module folder lookups (`loadContent`), `content.files[folder]` (`validateContent`), and `provinceStyles` / `waterLook` lookups (`validateWaterLooks`, `resolveWaterLook`), blocking prototype-inherited `waterLook` leakage.
   - Tightened `formatIssues()` to filter out arrays and non-string `file`/`message` entries.

3. **Physics & Lookup Entrypoints (`physics.ts`, `index.ts`, `workerd.ts`, `life/index.ts`):**
   - Guarded `spinMps()`, `rotationS()`, and `areaM2()` against non-positive, non-finite, and overflow inputs (returning finite `0` instead of `NaN`/`Infinity`).
   - Guarded `ringClass()`, `starClass()`, `material()`, and `plantSpeciesFor()` across both Vite (`index.ts`, `life/index.ts`) and Cloudflare Workers (`workerd.ts`) entrypoints so non-string / `Symbol` keys never throw `TypeError` during string interpolation.

4. **Tests (`content.test.ts`):**
   - Added unit regression tests covering non-string `$ref`, cyclic null-prototype unprintable values, array loaders/validators, prototype-inherited `waterLook`, physics non-positive/overflow bounds, and `Symbol` lookup keys.

## Checks & measurements

- `./node_modules/.bin/biome check` (`9` touched TS files): **0 issues**
- `./node_modules/.bin/tsc -p packages/content/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/content src/content.test.ts src/atmosphere-profile.test.ts src/life/ src/water/`: **4/4 files, 54/54 PASS in `387 ms`** (pure Node; `workerd.test.ts` miniflare loopback flagged for verifier)
