# 2026-12-14 — `feat-5982-options-graphics-cost-guidance` (#5982)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`@render-sky`)
- **Branch:** `antigravity/feat-5982-options-graphics-cost-guidance`
- **Issue:** `#5982` (`found` filed: `#6030`)
- **Owns:** `apps/web/src/options-drawer/**`, `docs/log/2026-12-14-feat-5982-options-graphics-cost-guidance.md`, `docs/log/2026-12-14-feat-5982-options-graphics-cost-guidance/*.jpg` (`packages/ui/src/panels/options/dialog-sections.ts` left untouched alongside `#5915`)

## 1. Control & Cost Audit (7 Requested Areas)

| Area | Shipped Controls / Owners | Runtime vs Reload | Qualitative Cost Guidance & Hardware Caveats | Missing Hardware / Follow-ups |
| --- | --- | --- | --- | --- |
| **Wildlife Density** | `Life Density` (`Minimal` / `Serene` / `Rich`, `options-drawer/life-density.ts`); `fauna` (`flags/fauna.ts`) | `Life Density` live (`__arcwardLifeDensity`); `fauna` reload (`no-fauna`, skipped on `?q=low`) | **Unranked on dense whole-page delta.** CPU ecology director `< 0.05 ms`; isolated `FaunaPass` `0.075–0.111 ms p50` @ `1080p/1440p` Metal 3 (`5ac3403a0`, `#5833`, `<= 0.45 ms` budget) and `Small Ring Fauna` `9.675 ms gpuSum`. `migration-flocks` stays opt-in. | Dense whole-page `fauna` ON vs OFF ABBA delta & integrated laptop GPU validation remain unmeasured. |
| **Cave Lighting** | `caves-lighting` (`flags/caves-lighting.ts`, `render/src/caves-lighting/`) | Reload (`no-caves-lighting`, skipped on `?q=low`) | **Moderate GPU in caves · Negligible outdoors.** Metal 3 `2560x1440` `wall_mixed`: `0.493–0.497 ms` coalesced / `0.330–0.332 ms` half-res (`#5957`, `-34%` from `0.750 ms`); `sky_shafts`: `0.353 / 0.263 ms` (`#5714`). Whole-page `Cave High` `gpuSum p50 = 10.779 ms -> 9.207 ms` when `no-caves-lighting` (`6.929 ms` Low). | Integrated laptop GPU whole-page cave FPS delta unmeasured. |
| **Vegetation Distance** | Quality preset (`Low`/`Medium` `plants: 'low'` vs `High`/`Ultra` `'high'`, `core/quality.ts`, `groundcover/cell.ts`, `trees/pass.ts`) | Tier reload (`?q=low` vs `high`) | **Unranked standalone.** Grass cuts `90 m -> 30 m`, trees `3 km -> 1.5 km`; High `gpu.trees` `0.028–0.087 ms` Metal 3 (`#4722`, `#5640`, `0.029 ms` in Meadow below); grass Hi-Z culled (`#5376`). Arch plants stay opt-in (`overview-plants`). | Follow-up: decide whether to expose a dedicated Vegetation Distance preset/slider; no inert switch added. |
| **Atmosphere & Clouds** | Grouped in `render-hifi` & Quality tier (`flags/atmo-hifi.ts`, `render/src/clouds/`) | Reload (`render-hifi` / Quality) | **Low GPU on Metal 3** (`atmosphere-hifi` `0.028–0.066 ms`, `atmo-hifi-apply` `0.131–0.332 ms`, `clouds` `0.473 ms` High -> `0.333 ms` Low on Meadow). | Integrated GPU capture absent; follow-up for standalone atmosphere/cloud toggles. |
| **Weather** | `weather-precip`, `weather-coupled` (`flags/weather-{precip,coupled}.ts`) | Reload (`no-weather-*`, skipped on `?q=low`) | **Low GPU standalone** (`WeatherPass` `0.172 ms` @ `1440p` / `0.198 ms` @ `1080p` Metal 3, `#5581`; Meadow `no-weather*` `8.924 ms` vs `9.378 ms` default); coupled storm front delta unranked. `terminator-weather` stays opt-in. | Integrated laptop rain/storm capture absent. |
| **Water** | Grouped in `render-hifi` & Quality tier (`render/src/water/pass.ts`) | Reload (`render-hifi` / Quality) | **Low–Moderate GPU** (`gpu.water p50 = 0.260–1.284 ms` across scenes on `1440p` Metal 3; `0.840–0.897 ms` Low). | Follow-up: standalone Water / Reflections switch outside Quality preset; zero inert switch added. |
| **Shadows** | `render-shadows` (`render/src/shadows/pass.ts`, `skeleton/default-flags.ts`) | Reload (`no-render-shadows`; cascades scale `2x1024` Low vs `4x2048` High) | **Low–Moderate GPU** (`gpu.shadows p50 = 0.118–0.187 ms` High, `0.081 ms` Low here; storm Low `p95` up to `0.98 ms` `#5838`). Disabling removes cast shadows visibly while keeping foliage/sky intact. | Scene-dependent shadow tail noted explicitly; integrated GPU tail unmeasured. |

## 2. Changes

- **`apps/web/src/options-drawer/living-ring-guidance.ts` (`529` LOC):** Pure metadata & resolvers mapping all 7 areas, per-flag visible-consequence wording verified against shader/flag behavior, conservative cost labels (explicitly marking uncertain/pending effects unranked), `resolveLifeDensityState`, `describeOptionControlState` (`url-on`, `url-off`, `low-quality`, `umbrella-off`, `custom-on/off`, `auto`), and `clearOptionOverride`.
- **`apps/web/src/options-drawer/living-ring-guide-dom.ts` (`139` LOC):** Non-hover inline guidance markup (`aria-describedby`), forced-setting explanations, expandable `<details>` evidence notes, and the 7-area `Living Ring Visuals & GPU Cost Guide` card grid inside `World & Visuals`.
- **`apps/web/src/options-drawer/life-density.ts` (`220` LOC):** Shows active `Minimal / Serene / Rich` consequences, locks & explains `Low quality (?q=low)` and `?lifeDensity=...` URL forced overrides, and adds `Use Auto (Serene)`.
- **`apps/web/src/options-drawer/preferences.ts` & `boot.ts` & `styles.ts`:** `buildOptionsReloadFlagList` drops stale per-flag URL pins when returning a control to Automatic (`resetOptionToAuto`), `applyReload()` preserves `?lifeDensity=` when set along with live position/preferences/unrelated choices, and `styles.ts` adds high-contrast / `forced-colors` / responsive wrapping styles without hover-only tooltips or overlapping controls.
- **`apps/web/src/options-drawer/living-ring-guidance.test.ts` & `options-drawer.browser.test.ts`:** Node and Playwright tests covering the 7-area mapping, wording checks against `@arcward/core` quality constants, full reduce -> reload -> `Use Auto` -> reload loop preserving position/progress/preferences + `resolveSkeletonDefaultFlags` agreement, `?q=low`, explicit URL pins, invalid storage, and `Life Density` worker sync.

## 3. Paired Apple Metal 3 Timings & Visual Verification

Captured on `darwin-arm64` headless Chrome (`apple · metal-3`, `isSoftwareAdapter: false`, unquantized WebGPU `timestamp-query: true`, `0` console/page/WebGPU errors):

| Scenario | Scene & Flags | Quality | Output -> Settled Canvas | `gpuSum` `p50 / p95` (ms) | `gpu.shadows` `p50` (ms) | `render.frame` `p50` (ms) | `sim.tick` `p50` (ms) | Screenshot |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| **Outdoor Meadow High (Default)** | `/r/amber-hollow?class=great&t=0.38` | `high` | `2560x1440` -> `2560x1440` | `9.378 / 11.991` | `0.118` | `1.847` | `0.301` | [`outdoor-high-shadows-on.jpg`](./2026-12-14-feat-5982-options-graphics-cost-guidance/outdoor-high-shadows-on.jpg) |
| **Outdoor Meadow High (`no-render-shadows`)** | Same Meadow + `no-render-shadows` | `high` | `2560x1440` -> `2560x1440` | `11.122 / 13.661` *(0 ms shadows; transient `horizon-skirt`/`sky-flocks` flush)* | `0` *(disabled)* | `1.526` | `0.216` | [`outdoor-high-shadows-off.jpg`](./2026-12-14-feat-5982-options-graphics-cost-guidance/outdoor-high-shadows-off.jpg) |
| **Outdoor Meadow High (`no-weather*`)** | Same Meadow + `no-weather,no-weather-precip,no-weather-coupled` | `high` | `2560x1440` -> `2560x1440` | `8.924 / 10.689` | `—` | `1.575` | `0.232` | `—` |
| **Outdoor Meadow Laptop Low (`?q=low`)** | `/r/amber-hollow?class=great&t=0.38&q=low` | `low` | `2160x1350` -> `1367x854` | **`6.869 / 7.185`** | `—` | `1.152` | **`0.048`** | [`outdoor-low-tier.jpg`](./2026-12-14-feat-5982-options-graphics-cost-guidance/outdoor-low-tier.jpg) |
| **Cave High Lit (`caves-lighting` ON)** | `/r/amber-hollow?class=great&t=0.35` (`mouth #11`, `underground-caves,caves-lighting`) | `high` | `2560x1440` -> `2560x1440` | `10.779 / 12.765` | `0.134` | `1.941` | `0.297` | [`cave-high-lighting-on.jpg`](./2026-12-14-feat-5982-options-graphics-cost-guidance/cave-high-lighting-on.jpg) *(isolated `workbench/caves-lighting.html` `1280x720`: `gpu.caves-lighting p50 = 0.668 ms`)* |
| **Cave High Unlit (`no-caves-lighting`)** | Same Cave + `underground-caves,no-caves-lighting` | `high` | `2560x1440` -> `2560x1440` | `9.207 / 12.119` | `0.187` | `1.807` | `0.274` | [`cave-high-lighting-off.jpg`](./2026-12-14-feat-5982-options-graphics-cost-guidance/cave-high-lighting-off.jpg) *(workbench `Dark / 0 Torches / Headlamp off`: `0.305 ms`)* |
| **Cave Laptop Low (`?q=low`)** | `/r/amber-hollow?class=great&t=0.35&q=low` | `low` | `2160x1350` -> `1367x854` | **`6.929 / 9.203`** | `0.081` | `1.260` | **`0.048`** | `—` |

### Live Options Drawer UI Captures (`?flags=options-drawer`)

- Desktop `1280x800`: [`options-drawer-desktop.jpg`](./2026-12-14-feat-5982-options-graphics-cost-guidance/options-drawer-desktop.jpg) — `scrollWidth === clientWidth === 702 px`, `guides = 7`, `Use Auto` rendered cleanly with zero horizontal overflow or control overlap. (Filed `#6030` for pre-existing `#arcward-ui` top-right Options pill intercepting pointer clicks on `.aw-opt-trigger` at desktop width.)
- Mobile `390x844`: [`options-drawer-mobile.jpg`](./2026-12-14-feat-5982-options-graphics-cost-guidance/options-drawer-mobile.jpg) — `scrollWidth === clientWidth === 356 px`, `guides = 7`, responsive stacking with zero horizontal overflow.

### Remaining Hardware Gaps Explicitly Flagged

- Integrated-GPU laptop (`Intel` / `AMD` / entry laptop WebGPU) whole-page FPS captures for dense wildlife, cave interiors, weather storms, atmosphere, and shadows were not run on this Apple Silicon host.
- Standalone whole-page `fauna` ON vs `no-fauna` ABBA delta on dense scenes, vegetation distance slider split, and standalone Atmosphere/Water toggles remain marked unranked / follow-up in the UI.

## 4. Checks

- **Phase 1 (Off-GPU `--browser=none`, `2893966e8`):** `pnpm check passed on 2893966e8 in 53 s` (`23/23` repo checks `3.3 s` incl. `max-loc`, `dead-code`, `flag-lifecycle`; `biome` `1,631` files `0` fixes; `typecheck` PASS; `test:node` `431/431` files / `2,534/2,534` tests incl. `19/19` in `options-drawer/`; `bundle-budget: passed`).
- **Phase 2 (Real Metal 3 strict check on latest synced head):** recorded on PR comment once final strict run completes.
