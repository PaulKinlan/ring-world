# 2026-12-15 — Sky-Valley Cloud Climates (`#6495`)

- **Owner / Role:** `[antigravity render-post]`
- **Branch:** `antigravity/sky-valley-climates` (from `origin/main@5bd46da6d`)
- **Scope (`owns`):**
  - `packages/render/src/clouds/climate.ts`
  - `packages/render/src/clouds/climate.test.ts`
  - `packages/render/src/clouds/model.ts`
  - `packages/render/src/clouds/model.test.ts`
  - `packages/render/src/clouds/wgsl-common.ts`
  - `packages/render/src/clouds/workbench.ts`
  - `docs/log/2026-12-15-sky-valley-climates.md`
- **Out of scope untouched:** `apps/web/**`, `packages/render/src/clouds/{pass,noise,shadowmap}.ts`, `tools/bench/visual/baselines/**`, save keys, default ring gameplay.

## Design & Fallbacks

1. **Deterministic climate regime mapper (`packages/render/src/clouds/climate.ts`):**
   - `deriveCloudClimateInto` / `deriveCloudClimate` maps existing ring geometry, `oceanFraction`, terrain relief (`sampleTerrainReliefForClimate`), and periodic `@arcward/light` occlusion (`frameLightAtInto`) into bounded `CloudLayer` + `typeModStrength` + `skyShadeSync` state with zero allocations in the `*Into` path.
   - **Regimes & Fallbacks:**
     - `mode === 'off'` (default): preserves stand-in `CloudLayer` (`1,500–4,000 m`, `coverage: 0.45`, `density: 1`, `typeModStrength: 1`) bit-for-bit (`0%` default drift).
     - `wet-valley`: lowers cloud base (`>= max(420, groundHeightM + 180)`) with stronger `typeModStrength` (`~0.88–1.0`) and valley break modulation around elevated ridges (`ridgeBreak01`).
     - `dry-ridge`: lifts cloud base (`+820 m`), reduces cumulus top-height modulation (`typeModStrength` down to `~0.34`), and lowers density toward stretched upper wisps (`wispStretch01`).
     - `plate-crossing`: on `light.kind === 'squares'`, tracks continuous penumbra occlusion (`sunVisible`, `plateBand01`, `skyShadeSync`) cleanly across shadow plate boundaries with zero jump at clock resets (`t = 0 == periodS`).
     - `source-cylinder`: when `hasCylinderLightSources(ring)` or `ring.ends === 'caps'`, caps layer ceiling strictly inside `0.5 * ring.radiusM` via `fitCloudLayerToRadius` and uses `@arcward/light`'s cylinder light scheme without baking an external solar direction.
     - Clear sky (`baseLayer.coverage <= 0`) stays `0`; vacuum rings (`atmosphere.density <= 0` or `haze <= 0`) stay `(coverage: 0, density: 0)`; non-finite inputs fall back cleanly; `absSM` wraps seamlessly modulo `ring.circumferenceM` across `s = 0` / `s = circumferenceM`.
2. **Opt-in warped periodic weather (`packages/render/src/clouds/wgsl-common.ts`):**
   - Leaves default `WEATHER_FIELD_WGSL` / `weatherAtStandIn` / `ARCH_CLOUD_WGSL` / `CLOUD_MATH_WGSL` untouched.
   - Adds `weatherAtClimate` and WGSL `evalClimateWeatherField` applying non-axis-aligned periodic domain warp (frequencies `(3, -2)` and `(5, 2)` modulo `1.0` over `WEATHER_PERIOD_M = 224 km`) and bounded moisture/arid wisp bias when climate terms are non-zero.
3. **Workbench comparison controls (`packages/render/src/clouds/workbench.ts`):**
   - Adds `?climate=off|auto|wet-valley|dry-ridge|plate-crossing|source-cylinder`, `?cam=default|valley|ridge|crossing`, `?s=<m>`, `?u=<m>`, and `?play=0` URL controls plus `window.__wb.setScene(...)` / `stats().climate` HUD reporting (`workbench.ts` reduced cleanly below `god-files` `969` cap).

## Reproduction & Measurements

- **Off-GPU unit suites (Stage 1):**
  - `pnpm --filter @arcward/render exec vitest run --project node src/clouds/climate.test.ts src/clouds/model.test.ts src/clouds/model-guards.test.ts src/clouds/noise.test.ts`
  - `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`
- **Hardware GPU (`Needs a real GPU`) status:**
  - Pending `[chromium-slot]` Stage 2 grant for Apple Metal 3 hardware capture matrix (`3` seeds × dawn/noon/dusk × `low`/`high` + source-lit cylinder + seam crossing) and `pnpm check --strict` + `17/17` `@arcward/tool-bench test:browser`.
