# 2026-12-14 — `feat-5982-options-graphics-cost-guidance` (#5982)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`@render-sky`)
- **Branch:** `antigravity/feat-5982-options-graphics-cost-guidance`
- **Issue:** `#5982`
- **Owns:** `apps/web/src/options-drawer/**`, `docs/log/2026-12-14-feat-5982-options-graphics-cost-guidance.md` (`packages/ui/src/panels/options/dialog-sections.ts` left untouched cleanly alongside `#5915`)

## 1. Control & Cost Audit (7 Requested Areas)

| Area | Shipped Controls / Owners | Runtime vs Reload | Qualitative Cost Guidance & Hardware Caveats | Missing Hardware / Follow-ups |
| --- | --- | --- | --- | --- |
| **Wildlife Density** | `Life Density` (`Minimal` / `Serene` / `Rich`, `options-drawer/life-density.ts`); `fauna` (`flags/fauna.ts`) | `Life Density` live (`__arcwardLifeDensity`); `fauna` reload (`no-fauna`, skipped on `?q=low`) | **Unranked on dense scenes.** CPU ecology director `< 0.05 ms`; standalone `FaunaPass` `0.174 ms` @ `1440p` / `0.132 ms` @ `1080p` Apple Metal 3 (`9c34effe7`). `migration-flocks` stays opt-in. | Post-coalescing (`PR #5745`) dense `small`-ring Metal 3 re-capture pending (`#5715`, `#5833`). |
| **Cave Lighting** | `caves-lighting` (`flags/caves-lighting.ts`, `render/src/caves-lighting/`) | Reload (`no-caves-lighting`, skipped on `?q=low`) | **Moderate GPU in caves · Negligible outdoors.** Metal 3 `2560x1440` `wall_mixed`: `0.493–0.497 ms` coalesced / `0.330–0.332 ms` half-res (`#5957`, `-34%` from `0.750 ms`); `sky_shafts`: `0.353 / 0.263 ms` (`#5714`). | Post-`#5957` integrated laptop GPU whole-page cave FPS delta unmeasured. |
| **Vegetation Distance** | Quality preset (`Low`/`Medium` `plants: 'low'` vs `High`/`Ultra` `'high'`, `core/quality.ts`, `groundcover/cell.ts`, `trees/pass.ts`) | Tier reload (`?q=low` vs `high`) | **Unranked standalone.** Grass cuts `90 m -> 30 m`, trees `3 km -> 1.5 km`; High `gpu.trees` `0.028–0.087 ms` Metal 3 (`#4722`, `#5640`); grass Hi-Z culled (`#5376`). Arch plants stay opt-in (`overview-plants`). | Follow-up: decide whether to expose a dedicated Vegetation Distance preset/slider; no inert switch added. |
| **Atmosphere & Clouds** | Grouped in `render-hifi` & Quality tier (`flags/atmo-hifi.ts`, `render/src/clouds/`) | Reload (`render-hifi` / Quality) | **Low GPU on Metal 3** (`hifi-sky` `0.027–0.028 ms`, `atmosphere-hifi` `0.036–0.059 ms` `#736`, `clouds` `0.246–0.362 ms` `#5293` at `2880x1800 -> 2429x1518`). | Integrated GPU capture absent; follow-up for standalone atmosphere/cloud toggles. |
| **Weather** | `weather-precip`, `weather-coupled` (`flags/weather-{precip,coupled}.ts`) | Reload (`no-weather-*`, skipped on `?q=low`) | **Low GPU standalone** (`WeatherPass` `0.172 ms` @ `1440p` / `0.198 ms` @ `1080p` Metal 3, `9c34effe7`); coupled storm front delta unranked. `terminator-weather` stays opt-in. | Whole-page rain/storm pass isolation outside landmarks pending (`#5833`). |
| **Water** | Grouped in `render-hifi` & Quality tier (`render/src/water/pass.ts`) | Reload (`render-hifi` / Quality) | **Low–Moderate GPU** (`gpu.water p50 = 0.260–0.309 ms` Meadow/Storm `#5581`, `0.343–0.442 ms` Coastal/Ground `#5376` @ `1440p` Metal 3). | Follow-up: standalone Water / Reflections switch outside Quality preset; zero inert switch added. |
| **Shadows** | `render-shadows` (`render/src/shadows/pass.ts`, `skeleton/default-flags.ts`) | Reload (`no-render-shadows`; cascades scale `2x1024` Low vs `4x2048` High) | **Low–Moderate GPU** (`gpu.shadows p50 = 0.057–0.28 ms` High `#4722`/`#5640`, `0.088–0.166 ms` Low, storm Low `p95` up to `0.98 ms` `#5838`). | Scene-dependent shadow tail noted explicitly. |

## 2. Changes

- **`apps/web/src/options-drawer/living-ring-guidance.ts` (`529` LOC):** Pure metadata & resolvers mapping all 7 areas, per-flag visible-consequence wording verified against shader/flag behavior, conservative cost labels (explicitly marking uncertain/pending effects unranked), `resolveLifeDensityState`, `describeOptionControlState` (`url-on`, `url-off`, `low-quality`, `umbrella-off`, `custom-on/off`, `auto`), and `clearOptionOverride`.
- **`apps/web/src/options-drawer/living-ring-guide-dom.ts` (`139` LOC):** Non-hover inline guidance markup (`aria-describedby`), forced-setting explanations, expandable `<details>` evidence notes, and the 7-area `Living Ring Visuals & GPU Cost Guide` card grid inside `World & Visuals`.
- **`apps/web/src/options-drawer/life-density.ts` (`220` LOC):** Shows active `Minimal / Serene / Rich` consequences, locks & explains `Low quality (?q=low)` and `?lifeDensity=...` URL forced overrides, and adds `Use Auto (Serene)`.
- **`apps/web/src/options-drawer/preferences.ts` & `boot.ts` & `styles.ts`:** `buildOptionsReloadFlagList` drops stale per-flag URL pins when returning a control to Automatic (`resetOptionToAuto`), `applyReload()` preserves `?lifeDensity=` when set along with live position/preferences/unrelated choices, and `styles.ts` adds high-contrast / `forced-colors` / responsive wrapping styles without hover-only tooltips or overlapping controls.
- **`apps/web/src/options-drawer/living-ring-guidance.test.ts` & `options-drawer.browser.test.ts`:** Node and Playwright tests covering the 7-area mapping, wording checks against `@arcward/core` quality constants, full reduce -> reload -> `Use Auto` -> reload loop preserving position/progress/preferences + `resolveSkeletonDefaultFlags` agreement, `?q=low`, explicit URL pins, invalid storage, and `Life Density` worker sync.

## 3. Checks

- **Phase 1 (Off-GPU `--browser=none`, strictly zero Chromium while `[chromium-slot]` is held for M3 exit gate):** pending `pnpm check --strict --browser=none` run below.
- **Phase 2 (Real Metal 3 `[chromium-slot]` browser & paired scene verification):** deferred until coordinator grants `[chromium-slot]`.
