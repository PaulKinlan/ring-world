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

## Real-GPU verification (Apple Metal 3)

- **When:** `2026-12-15T11:57–12:00Z` (branch merged onto `origin/main@ab6eed622`)
- **Browser / Adapter / Platform:** Chromium `159.0.8154.6` (headless, standalone launcher via `tools/bench/src/runner.ts`) · `apple metal-3` · `darwin arm64`
- **Scene:** `packages/render/workbench/clouds.html` (`hifi` atmosphere + synthetic terrain + `CloudsPass`, `?flags=cylinder-light-sources` enabled in workbench, `s = 100 m`, `u = 0 m`, `still=1&hud=0`), `1280×720` captures after 30–40 converged frames; JPEG captures kept outside Git in the scratch directory (`#5306`).
- **Errors:** `0` workbench errors, `0` page console errors across both runs.

### 1. Great ring plate crossing (`?preset=great&climate=plate-crossing`)

URL direct-load smoke check:
- `?preset=great&climate=plate-crossing&cam=crossing` -> `regime=plate-crossing`, `sunVisible=0.392`, `skyShadeSync=0.608`, layer `1582–4006 m`.
- `?preset=great&climate=plate-crossing&cam=umbra` -> `regime=plate-crossing`, `sunVisible=0.000`, `skyShadeSync=0.967`, layer `1582–4006 m`.

Matrix (`1280×720`, `yaw = 0.209`, `pitch = 0.192`, `h = 180 m`, `fov = 62°`, base `cov = 0.52`, `dens = 1.0`, `1500–4000 m`):

| Time (`?t=`) | Tier | Climate | Mean luma | `sunVisible` | `skyShadeSync` | Regime | Layer (m) | Cov | Dens |
| --- | --- | --- | ---: | ---: | ---: | --- | --- | ---: | ---: |
| lit (`0.5`) | low | `off` | 181.81 | — | — | `balanced` | 1500–4000 | 0.520 | 1.000 |
| lit (`0.5`) | low | `plate-crossing` | 181.12 | 1.000 | 0.000 | `plate-crossing` | 1586–4007 | 0.537 | 0.928 |
| lit (`0.5`) | high | `off` | 179.51 | — | — | `balanced` | 1500–4000 | 0.520 | 1.000 |
| lit (`0.5`) | high | `plate-crossing` | 176.38 | 1.000 | 0.000 | `plate-crossing` | 1586–4007 | 0.537 | 0.987 |
| penumbra (`0.22`) | low | `off` | 143.64 | — | — | `balanced` | 1500–4000 | 0.520 | 1.000 |
| penumbra (`0.22`) | low | `plate-crossing` | 144.59 | 0.392 | 0.608 | `plate-crossing` | 1586–4007 | 0.546 | 0.940 |
| penumbra (`0.22`) | high | `off` | 138.76 | — | — | `balanced` | 1500–4000 | 0.520 | 1.000 |
| penumbra (`0.22`) | high | `plate-crossing` | 136.57 | 0.392 | 0.608 | `plate-crossing` | 1586–4007 | 0.546 | 1.000 |
| umbra (`0.1`) | low | `off` | 47.12 | — | — | `balanced` | 1500–4000 | 0.520 | 1.000 |
| umbra (`0.1`) | low | `plate-crossing` | 45.98 | 0.000 | 0.967 | `plate-crossing` | 1586–4007 | 0.537 | 0.928 |
| umbra (`0.1`) | high | `off` | 46.39 | — | — | `balanced` | 1500–4000 | 0.520 | 1.000 |
| umbra (`0.1`) | high | `plate-crossing` | 45.22 | 0.000 | 0.967 | `plate-crossing` | 1586–4007 | 0.537 | 0.987 |

*(Note: when `climate=off`, pre-existing `applyWorkbenchClimateSettings` leaves the previous frame's `sunVisible` / `skyShadeSync` in `climateState` without running `deriveCloudClimateInto`, so those columns are shown as `—` above. Visually verified penumbra and umbra high-tier captures show clean darkening from `176.38` → `136.57` → `45.22` with shadow-plate gaps visible along the ring arch.)*

### 2. Island Three closed cylinder (`?preset=island-three`, `R = 3200 m`)

Two camera angles were captured:
- **Default cross-ring framing** (`yaw = 0.209`, `pitch = 0.192`, `h = 180 m`, `fov = 62°`, base `cov = 0.52`): on `R = 3200 m` this looks into the curved-up cylinder floor/opposite wall. `auto` and `source-cylinder` both select `source-cylinder`, clamp layer to `640–1600 m` (`<= 0.5 * R`), `cov = 0.460`, `dens = 0.877` (low) / `0.920` (high), `typeMod = 0.763`. Mean luma: noon low `163.84` (`off`) / `163.41` (`auto` & `source-cylinder`), noon high `163.80` (all three), dusk low `72.31` (`off`) / `72.33` (`auto` & `source-cylinder`), dusk high `72.46` (all three).
- **Axis-aligned interior framing** (`yaw = π/2`, `pitch = 0.7`, `h = 60 m`, `fov = 70°`, matching `cylinder-sources-night.browser.test.ts` so rays look down the cylinder axis toward the end-cap and axis-line lamp):

| Time (`?t=`) | Base cov | Tier | Climate | Mean luma | Regime | Layer (m) | Cov | Dens |
| --- | ---: | --- | --- | ---: | --- | --- | ---: | ---: |
| noon (`0.5`) | 0.52 | low | `off` | 139.80 | `balanced` | 1500–4000 | 0.520 | 1.000 |
| noon (`0.5`) | 0.52 | low | `auto` | 135.40 | `source-cylinder` | 640–1600 | 0.460 | 0.877 |
| noon (`0.5`) | 0.52 | low | `source-cylinder` | 135.40 | `source-cylinder` | 640–1600 | 0.460 | 0.877 |
| noon (`0.5`) | 0.52 | high | `off` | 142.41 | `balanced` | 1500–4000 | 0.520 | 1.000 |
| noon (`0.5`) | 0.52 | high | `auto` | 138.09 | `source-cylinder` | 640–1600 | 0.460 | 0.920 |
| noon (`0.5`) | 0.52 | high | `source-cylinder` | 138.10 | `source-cylinder` | 640–1600 | 0.460 | 0.920 |
| dusk (`0.73`) | 0.52 | low | `off` | 63.35 | `balanced` | 1500–4000 | 0.520 | 1.000 |
| dusk (`0.73`) | 0.52 | low | `source-cylinder` | 57.24 | `source-cylinder` | 640–1600 | 0.460 | 0.877 |
| dusk (`0.73`) | 0.52 | high | `off` | 64.73 | `balanced` | 1500–4000 | 0.520 | 1.000 |
| dusk (`0.73`) | 0.52 | high | `source-cylinder` | 58.70 | `source-cylinder` | 640–1600 | 0.460 | 0.920 |
| night (`0.9`) | 0.52 | low | `off` | 2.04 | `balanced` | 1500–4000 | 0.520 | 1.000 |
| night (`0.9`) | 0.52 | low | `source-cylinder` | 1.79 | `source-cylinder` | 640–1600 | 0.460 | 0.877 |
| night (`0.9`) | 0.52 | high | `off` | 2.04 | `balanced` | 1500–4000 | 0.520 | 1.000 |
| night (`0.9`) | 0.52 | high | `source-cylinder` | 1.79 | `source-cylinder` | 640–1600 | 0.460 | 0.920 |
| noon (`0.5`) | 0.85 | low | `off` | 209.62 | `balanced` | 1500–4000 | 0.850 | 1.000 |
| noon (`0.5`) | 0.85 | low | `auto` | 135.40 | `source-cylinder` | 640–1600 | 0.460 | 0.877 |
| noon (`0.5`) | 0.85 | low | `source-cylinder` | 135.40 | `source-cylinder` | 640–1600 | 0.460 | 0.877 |
| noon (`0.5`) | 0.85 | high | `off` | 209.10 | `balanced` | 1500–4000 | 0.850 | 1.000 |
| noon (`0.5`) | 0.85 | high | `auto` | 138.10 | `source-cylinder` | 640–1600 | 0.460 | 0.920 |
| noon (`0.5`) | 0.85 | high | `source-cylinder` | 138.09 | `source-cylinder` | 640–1600 | 0.460 | 0.920 |

*(Note: `CloudsPass` internally calls `fitCloudLayerToRadius`, so even under `off` the rendered deck is capped under `0.5 * R`, though `off` keeps the raw base coverage (`0.85`, filling the view with overcast white at luma `209.10`), whereas `auto` / `source-cylinder` clamps coverage to `0.460` (`138.09`), leaving the central axis lamp and end-cap unobstructed. At night (`t = 0.9`) the lamp is off and clouds stay dark (`1.79`).)*

### 3. `gpu.clouds` timing (`1920×1080`, moving weather, `windSpeed = 12`)

| Scene | Tier | Climate | Samples | p50 ms | p95 ms | FPS |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| `island-three` noon (default cam, `cov=0.52`) | low | `off` | 75 | 0.181 | 0.214 | 60.0 |
| `island-three` noon (default cam, `cov=0.52`) | low | `source-cylinder` | 75 | 0.143 | 0.211 | 60.0 |
| `island-three` noon (default cam, `cov=0.52`) | high | `off` | 75 | 0.191 | 0.266 | 60.0 |
| `island-three` noon (default cam, `cov=0.52`) | high | `source-cylinder` | 75 | 0.146 | 0.280 | 59.9 |
| `island-three` noon (axis cam, `cov=0.85`) | low | `off` | 75 | 0.861 | 0.935 | 60.0 |
| `island-three` noon (axis cam, `cov=0.85`) | low | `source-cylinder` | 75 | 0.456 | 0.884 | 60.0 |
| `island-three` noon (axis cam, `cov=0.85`) | high | `off` | 99 | 0.478 | 0.984 | 59.9 |
| `island-three` noon (axis cam, `cov=0.85`) | high | `source-cylinder` | 74 | 0.894 | 1.425 | 60.0 |
| `great` penumbra (`t=0.22`, `cov=0.52`) | low | `off` | 74 | 0.663 | 1.130 | 60.1 |
| `great` penumbra (`t=0.22`, `cov=0.52`) | low | `plate-crossing` | 74 | 0.684 | 0.831 | 60.1 |
| `great` penumbra (`t=0.22`, `cov=0.52`) | high | `off` | 75 | 0.991 | 1.406 | 60.0 |
| `great` penumbra (`t=0.22`, `cov=0.52`) | high | `plate-crossing` | 75 | 0.972 | 1.161 | 60.0 |

*(At `cov=0.85` high on the axis camera, `off` is completely opaque overhead so transmittance early-exit fires earlier (`0.478 ms`) than the sparser clamped `source-cylinder` deck (`0.894 ms`); both remain well under `1.5 ms` p95 at 60 FPS.)*

Both pending `#6495` hardware capture rows are now recorded on Apple Metal 3; `needs-gpu-check` can be removed from PR `#6540`.
