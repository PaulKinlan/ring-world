# 2026-12-11 — Fix #4855: Neutral preset keys and labels across content, ringspec, render, ui, and web

**Tool / Model:** Antigravity (`ui-craft`)  
**Issue:** [#4855](https://github.com/PaulKinlan/ring-world/issues/4855)  
**Branch:** `antigravity/fix-4855-neutral-preset-names`  
**Decision record:** [docs/decisions/2026-12-11-neutral-preset-names.md](../decisions/2026-12-11-neutral-preset-names.md) (`proposed`)

## What we did

Renamed player-facing presets, labels, descriptions, showcase cards, Featured Worlds, flag docs, and source comments that used names from other fiction works (`Island Three`, `Rama`, `Heaven's River`, `Niven`) to neutral Arcward geometry terms while keeping general hard-SF engineering terms (`O'Neill cylinder`, `Bishop ring`, `Topopolis`) and preserving legacy preset keys / URL parameters as backwards-compatible aliases (`decision 0008`):

- **`packages/content/src/ring-classes/great.json`:** `"Niven scale."` -> `"Star-centred great scale."`
- **`packages/ringspec/src/{constants,presets,cylinder.test}.ts`:**
  - Added canonical `closedCylinder`, `bandedCylinder`, `deepCylinder`, `topopolis` keys as the only enumerable properties on `cylinderPresets`, and defined legacy keys (`islandThree`, `islandThreeBanded`, `rama`, `heavensRiver`) as non-enumerable own alias properties referencing the exact same frozen `RingOverrides` objects (so `Object.keys`/`Object.entries` yields only the 4 canonical presets without duplicating loops).
  - Updated comments and cylinder unit tests to verify `Object.keys(cylinderPresets)`, canonical neutral specs, and `===` identity with legacy aliases.
- **`packages/sim/src/lap/lap.test.ts`, `packages/worldgen/src/journeys/journeys.test.ts` & `apps/collector/src/mcp/id-alias.ts`:**
  - Updated `lap.test.ts` and `journeys.test.ts` to use the canonical `closedCylinder`, `bandedCylinder`, `deepCylinder`, `topopolis` keys from `{ ...presets, ...cylinderPresets }`.
  - Updated `CURATED_RING_KEYS` in `id-alias.ts` to read `Object.getOwnPropertyNames(cylinderPresets)` so both canonical neutral slugs and legacy alias slugs remain curated for shareable world URLs.
- **`packages/render/src/{index,sky/presets,sky/oneill,sky/oneill.test,sky/pass.browser.test}.ts`:**
  - Updated `sky/presets.ts` (`'Star-centred scale ...'`), `OneillCylinderPresetId` (`'closed-cylinder' | 'banded-cylinder' | 'deep-cylinder' | 'topopolis'`), added `OneillCylinderPresetAliasId` (`'island-three' | 'island-three-banded' | 'rama'`), kept legacy keys on `ONEILL_CYLINDER_PRESETS` as non-enumerable own aliases with neutral `'Closed Cylinder'`, `'Banded Cylinder'`, `'Deep Cylinder'`, `'Topopolis'` labels/summaries, and updated sky tests.
- **`packages/ui/src/{types,panels/ring-picker/orrery,panels/ring-picker/panel.test,panels/world-lab/{types,panel,panel.test,panel.browser.test},workbench.test}.ts`, `packages/ui/workbench/all-panels.ts`:**
  - Updated `WorldLabPresetId` and showcase cards (`closed-cylinder`, `banded-cylinder`, `deep-cylinder`, `deep-cylinder-interior`) with neutral labels (`Closed Cylinder · Continuous`, `Banded Cylinder · 3+3`, `Deep Cylinder`), added `LEGACY_PRESET_ALIASES` inside `presetById()` so legacy selection strings normalize cleanly, updated UI comments (`orrery.ts`, `types.ts`), and updated panel/workbench tests.
- **`apps/web/src/{oneill-cylinder,world-lab,options-drawer,ring-atlas,flags,flag-hub}` + `README.md`:**
  - Updated `HABITAT_CHOICES`, `ONEILL_HUD_PRESET_LINKS`, `OneillHudReadout.habitatClass`, `resolveInitialCylinderSelection`, `buildOneillPresetUrl`, and `canonicalOneillPresetId()` so UI surfaces display neutral names (`Closed Cylinder`, `Banded Cylinder`, `Deep Cylinder`, `Topopolis`) while legacy `?cylinder=` / `?preset=` aliases (`island-three`, `island-three-banded`, `rama`, `heavens-river`) normalize cleanly.
  - Updated `ring-atlas` Featured Worlds (`Closed Cylinder (Continuous)`, `Banded Cylinder (3+3 Windows)`, `Deep Hollow Cylinder`) and `Flag Hub` / `Options Drawer` descriptions + expanded `ipBannedRe` in `options-drawer.test.ts` to block `island three` and `heaven's river`.
  - Regenerated root `README.md` flag table via `pnpm --filter @arcward/web flags:doc`.

## Checks

- Off-GPU workspace check before PR opening: `pnpm check --strict --browser=none passed on 49691d268 in 64 s` (`19/19` repo checks including `ip-hygiene`, `decisions`, `layers`; `29/29` affected Turbo tasks across `@arcward/content`, `@arcward/ringspec`, `@arcward/light`, `@arcward/render`, `@arcward/ui`, `@arcward/sim`, `@arcward/worldgen`, `@arcward/collector`, `@arcward/web`, including `@arcward/web` `344/344` / `2060/2060` Node tests and `@arcward/collector` `50/50` / `349/349`).
- Pending full Chromium/WebGPU `pnpm check --strict` when `@ui-craft` reaches the front of `[chromium-slot]`.
