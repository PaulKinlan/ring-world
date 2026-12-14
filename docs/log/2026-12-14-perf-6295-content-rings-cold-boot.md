# Log: perf(content,ringspec) cold-boot `@arcward/content` trim (#6295)

- **Branch:** `antigravity/perf-6295-content-rings-cold-boot` (from `origin/main@efe786283`)
- **Issue:** `#6295`
- **Role:** `[antigravity m4-bundle]`

## Goal

Eliminate top-level schema validation (`assertSupported`) side effects and monolithic `loadContent` bundling in `@arcward/content` so `@arcward/ringspec` on bare `/` cold boot only pulls `ring-classes/*.json` and `star-classes/*.json` (without `schemas/*.json`, `schema-check.ts`, `life/`, `water/`, `materials/`, or `province-styles/`).

## Baseline (`origin/main@6fd9b3e45`)

- `apps/web/dist/index.html` + initial `<link rel="modulepreload">` total: `328,641 B` raw / `111,059 B` gz
- `assets/src-BMXA_skX.js` (`@arcward/content`): `43,543 B` raw / `13,811 B` gz
- Raw `ring-classes/*.json` + `star-classes/*.json` combined: `5,600 B` raw / `1,636 B` gz

## Changes & Measurements

_(To be recorded after implementation and checks.)_
