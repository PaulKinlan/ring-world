# Log: perf(content) cold-boot `@arcward/content` trim (#6295)

- **Branch:** `antigravity/perf-6295-content-rings-cold-boot` (from `origin/main@efe786283`)
- **Issue:** `#6295`
- **Role:** `[antigravity m4-bundle]`

## Goal

Eliminate top-level schema validation (`assertSupported`) side effects and monolithic `loadContent` bundling in `@arcward/content` so `@arcward/ringspec` on bare `/` cold boot pulls only `ring-classes/*.json` and `star-classes/*.json` (without `schemas/*.json`, `schema-check.ts`, `life/`, `water/`, `materials/`, or `province-styles/`).

## Design Note on `@arcward/content` Entry Contract

Workspace policy (`tools/check/src/layers.ts` and `tools/check/src/imports.ts`) enforces single-entry imports (`"."` only, no `@arcward/content/<subpath>` exports). By turning `packages/content/src/index.ts` into a pure barrel over isolated domain modules (`rings.ts`, `terrain.ts`, `validate.ts`, `folder.ts`, `life/index.ts`, `water/index.ts`, `survival-items/index.ts`) and deferring `assertSupported(...)` schema verification into the explicit validation helpers, Rolldown + `"sideEffects": false` tree-shakes unused schemas and sibling domains cleanly through the single canonical `@arcward/content` entry without requiring deep imports.

## Changes

- `packages/content/src/folder.ts`: extracted shared, schema-free `loadFolder`, `folderData`, and `safeKeyText` helpers.
- `packages/content/src/rings.ts`: isolated `ringClasses`, `starClasses`, `ringClass`, and `starClass` using `{ eager: true, import: 'default' }` and `/* @__PURE__ */` annotations with zero schema imports.
- `packages/content/src/terrain.ts`: isolated `materials`, `provinceStyles`, and `material`.
- `packages/content/src/validate.ts`: moved `validate` and `assertValid` out of `index.ts`.
- `packages/content/src/load.ts`, `life/load.ts`, `water/load.ts`, `survival-items/load.ts`: moved top-level `assertSupported(...)` checks into `validateContent`, `validatePlantSpecies`, `validateWaterLooks`, and `validateLoadedSurvivalItems` (guarded to run once per validation lifecycle).
- `packages/content/src/index.ts`, `life/index.ts`, `water/index.ts`, `survival-items/index.ts`, `workerd.ts`: converted `index.ts` to a pure re-export barrel and annotated top-level loaders with `/* @__PURE__ */`.
- `packages/content/src/content.test.ts`: added regression test verifying `assertSupported` is not invoked on import of `rings.ts` or `index.ts` and runs on `validate()`.

## Measurements

- **Baseline (`origin/main@6fd9b3e45`):**
  - `apps/web/dist/index.html` + initial preloads: `328,641 B` raw / `111,059 B` gz
  - Shared `@arcward/content` chunk (`assets/src-BMXA_skX.js`): `43,543 B` raw / `13,811 B` gz
- **After (`pnpm --filter @arcward/web run build`, branch `antigravity/perf-6295-content-rings-cold-boot`):**
  - `apps/web/dist/index.html` + initial preloads: `293,244 B` raw / `100,578 B` gz (`-35,397 B` raw / **`-10,481 B` gz**)
  - Slim ring/star chunk (`assets/rings-BL5pRKZK.js`): `7,838 B` raw / **`3,241 B` gz** (`-35,705 B` raw / `-10,570 B` gz`)

## Checks

- `pnpm --filter @arcward/content test:node`: 7/7 files, 69/69 tests passed (`299ms`)
- Stage 1 `pnpm check --strict --browser=none` on `1d7bedb5e`: passed (`29/29` tasks uncached, `bundle-budget: passed`, `114 s`)
