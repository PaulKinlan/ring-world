# 2026-12-15 — Clouds workbench cylinder preset and plate-shadow times (`#6533`)

- **Owner / Role:** `[antigravity render-post]`
- **Branch:** `antigravity/feat-6533-clouds-wb-cylinder-umbra` (from `origin/main@20b60d74a`)
- **Follow-up to:** `#6495` / PR `#6512`, whose log listed two hardware captures that the clouds workbench could not take.
- **Files:** `packages/render/src/clouds/{climate-presets.ts,climate-presets.test.ts,climate.ts,workbench.ts}`, this log.

## Why

- The clouds workbench only offered the open `SKY_PRESETS` rings, so the `source-cylinder` climate regime could not be captured on a real closed cylinder.
- On the `great` (shadow-plate) preset, the dawn/noon/dusk fractions used for the `#6495` matrix (`t = 0.27 / 0.5 / 0.73`) all resolve to full light (`sunVisible 1.0`), so the `plate-crossing` penumbra/umbra path was unit-test only.

## What changed

1. `climate-presets.ts` (new, `49` LOC): `CLOUDS_WORKBENCH_PRESETS` = every `SKY_PRESETS` entry unchanged plus `island-three`, a lamp-lit closed O'Neill cylinder built the same way as `cylinder-sources-night.browser.test.ts` (`withLightKind(orbital, 'artificial', { kind: 'axis-line', condition: 1 })` → `buildOneillCylinderRingSpec(…, 'island-three')`). `cloudsWorkbenchPresetById` falls back to `tuned` for unknown ids. `GREAT_RING_PENUMBRA_T = 0.22` and `GREAT_RING_UMBRA_T = 0.1` name the `?t=` values that land in plate penumbra (`sunVisible ≈ 0.39`) and umbra (`0.00`) on `great`, measured with `timeForDayFraction(spec, 0, t)` + `frameLightAtInto` at `s = 100 m`.
2. `climate.ts`: camera preset `crossing` now uses the penumbra fraction (it used `0.72`, which is fully lit on `great`), and a new `umbra` preset uses the umbra fraction. `?cam=umbra` is accepted.
3. `workbench.ts` (`914 <= 969` LOC): preset buttons, `?preset=` and `setScene({ preset })` use the new list, so `?preset=island-three` works. The renderer now gets `CYLINDER_LIGHT_SOURCES_FLAG` and `cylinderSourcesLightFill`, matching what the render worker uses under that flag. Both only change anything on closed cylinders with their own sources: `cylinderSourcesLightFill` calls `skyLightFill` first and returns early for every open ring, and `CloudsPass` only reads the flag for `hasCylinderLightSources` rings.

## Checks

- `climate-presets.test.ts` (`4` tests): preset list keeps every open preset and adds the cylinder (`ends: 'caps'`, `hasCylinderLightSources`), unknown/empty/`__proto__` ids fall back to `tuned`, the cylinder drives the `source-cylinder` regime with the deck under `0.5 * R`, and `great` resolves `0.27 / 0.5 / 0.73` to full light, `0.22` to penumbra and `0.1` to umbra (with `plate-crossing` shade sync rising into umbra).
- Stage 1 off-GPU `pnpm check --strict --browser=none`: recorded on the PR.

## Still needs a real GPU

- Capture `?preset=island-three&climate=off|auto|source-cylinder` and `?preset=great&climate=plate-crossing&cam=crossing|umbra` on Apple Metal 3 (luma, layer, `gpu.clouds` p50/p95), then clear `needs-gpu-check` here and on `#6495`'s rows. Pending the next `[chromium-slot]`.
