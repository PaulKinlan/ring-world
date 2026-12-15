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

## Hardware GPU results (Stage 2, 2026-12-15)

- **Environment:** Chromium `159.0.8154.6` headless via the repo's standalone launcher (`tools/bench/src/runner.ts`), adapter `apple metal-3`, `darwin arm64`. Scene: `packages/render/workbench/clouds.html` (hifi atmosphere + synthetic terrain + `CloudsPass`), base layer `1,500–4,000 m`, coverage `0.52`, density `1.0`, camera `alt 180 m`, `yaw 0.209`, `pitch 0.192`, `fov 62°`, `s = 100 m`, `u = 0`. Flags: workbench defaults (`atmo-hifi`, `render-terrain`, `render-clouds`). Captures were 1280×720 JPEGs after 40 converged frames, kept outside Git per `#5306` (driven by a scratch Playwright harness calling `window.__wb.setScene({ climate, sM, uM, ... })`).
- **Defect found and fixed on hardware:** the first capture run moved the `auto` cloud base by up to `238.6 m` between camera positions `100 m` apart, because relief was read from a `900 m` probe around the local hillock under the camera. `sampleTerrainReliefForClimate` now reads two 8-probe rings (`2.5 km`, `6 km`) of heights low-passed at a `3,000 m` sample step (sub-`9 km` octaves dropped) and keeps the local sample only for the ground-clearance floor. New regression test: `<= 12 m` base change per `50 m` across a `6 km` walk over the seam. Re-measured on hardware: max adjacent base change across the seam samples `4.89 m` (was `238.56 m`).
- **`climate=off` parity:** default vs explicit `off` both report layer `1,500–4,000 m`, coverage `0.52`, density `1`, `typeModStrength 1`; pixel diff `0.143%` changed, mean abs diff `0.034` (frame-to-frame temporal noise between two captures, same layer inputs).
- **Composition matrix (3 seeds: `tuned`, `small`, `great` presets × dawn `0.27` / noon `0.5` / dusk `0.73` × Low/High, `off` vs `auto`):** all 36 captures rendered with `0` workbench errors and `0` console errors. `auto` resolved to `balanced` everywhere at `s = 100 m` (layer `1,586–4,008 m`, coverage `0.506`, density `0.884` Low / `0.940` High, `typeModStrength 0.776`); mean-luma change vs `off` from `+0.06` to `-7.84` (largest on `small` at dawn). Forced regimes on `tuned` noon High: `wet-valley` layer `1,290–3,838 m`, coverage `0.540`, density `1.000`, `typeModStrength 0.871`; `dry-ridge` layer `2,137–4,240 m`, coverage `0.434`, density `0.743`, `typeModStrength 0.445`.
- **Seam crossing (`tuned`, High, `s = C-300 … +300 m`):** mean-luma max adjacent change `13.78` with `auto` vs `20.08` with `off` over the same camera path, so the luma steps come from camera/terrain motion, not the climate layer. **Clock reset:** `t = 0.9999` vs `t = 0` luma `4.083` vs `4.084`, base `1,585.53 m` both (no flash).
- **`gpu.clouds` timing (1920×1080, `tuned` noon, moving weather, ~75 samples each):**

  | Tier | Climate | p50 ms | p95 ms |
  | --- | --- | ---: | ---: |
  | Low | off | 0.663 | 0.715 |
  | Low | auto | 0.670 | 0.712 |
  | Low | wet-valley | 0.695 | 0.747 |
  | Low | dry-ridge | 0.532 | 0.698 |
  | High | off | 0.512 | 1.094 |
  | High | auto | 1.055 | 1.103 |
  | High | wet-valley | 1.068 | 1.178 |
  | High | dry-ridge | 0.668 | 0.708 |

  No extra pass, no new assets; p95 stays within `+0.084 ms` of `off` on every row (High `off` p50 `0.512` is a bimodal sample; its p95 `1.094` matches `auto`).

## Limitations / still needs a real GPU (`needs-gpu-check` stays on the PR)

- **Source-lit cylinder capture:** the clouds workbench has no closed-cylinder preset, so the `source-cylinder` regime was verified by unit test only (`island-three` cylinder: `isCylinderSource`, layer top `<= 0.5 * R`). A hardware capture needs a cylinder preset in the workbench (follow-up).
- **Plate-crossing umbra capture:** on the `great` (star-centred, shadow-plate) preset the workbench dawn/noon/dusk fractions all stayed lit (`sunVisible 1.000`, identical luma with climate `off` too), so penumbra/umbra synchronisation is verified by unit test only (`great` preset, 240-sample cycle, `t = 0 == periodS`).
- **Motion over the seam** was checked with stills at `150 m` steps, not a video capture.
- These are opt-in workbench controls; the deployed skeleton is unchanged (no flag, default `off`).
