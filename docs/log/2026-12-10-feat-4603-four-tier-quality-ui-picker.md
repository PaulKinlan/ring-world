# 2026-12-10 — Four-Tier Quality Preset UI Picker (`#4603` Step 2b)

- **Tool / Model:** `antigravity hydrogen-l-tf-high (@render-trees)`
- **Branch:** `antigravity/feat-4603-four-tier-quality-ui-picker`
- **Issue / Decision:** `Refs #4603` (UI picker side; zero overlap with `#4654` engine/worker changes).

## What was done

1. **Shared UI contract (`packages/ui/src/types.ts`):**
   - Imported `QualityPreset` from `@arcward/core`.
   - Added optional `qualityPreset?: QualityPreset` to `UiState`, optional `readonly preset?: QualityPreset` to `UiQualityInfo`, and optional `setQualityPreset?(preset: QualityPreset): void` to `UiApi`, preserving legacy `quality: Quality` & `setQuality(q)` 100%.
2. **Core Options 4-tier picker gated on `api.setQualityPreset` (`packages/ui/src/panels/options/{types,panel}.ts`):**
   - Added optional `readonly qualityPreset?: QualityPreset` on `OptionsSettings`, validated cleanly via `ownProp` + `isQualityPreset` in `normalizeOptionsSettings`, keeping `DEFAULT_OPTIONS_SETTINGS` unchanged and forwarding `resolveQualityPreset(...)` to `api.setQualityPreset` when present (or `api.setQuality` otherwise).
   - When `typeof api.setQualityPreset === 'function'`, `options/panel.ts` renders the 4-tier `Low | Medium | High | Ultra` (`data-quality-preset="low|medium|high|ultra"`) segmented group (`flex-wrap: wrap` for zero `390x844` overflow), accessible hint (`Medium = balanced Apple Silicon/integrated 60 fps · Ultra = showcase max`), `aria-pressed` sync across initial state, `subscribeQuality`, `render(changed)` external preset updates (e.g. downshift), `localStorage` persistence (`arcward.options.v1`), `Reset Defaults` (`high`), and listener teardown on `destroy()`.
   - When `api.setQualityPreset` is omitted (bare `/` default today), preserves the exact existing 2-button `High | Low` picker unchanged.
3. **Mobile Menu quality selector parity (`packages/ui/src/panels/mobile-menu/panel.ts`):**
   - Added `currentQualityPreset` and `buildQualityPresetNavigationPath` alongside existing 2-tier `currentQuality` & `buildQualityNavigationPath`.
   - When `typeof api.setQualityPreset === 'function'`, renders `Low | Medium | High | Ultra` (`data-quality-preset`) + hint cleanly inside `.aw-p-quality`; otherwise preserves exact 2-button `Low / High` navigation links.
4. **Feature-flag UI bridge (`apps/web/src/flags/ui-onboarding-and-privacy.ts`):**
   - Added `fourTierQualityUiBridge(app)` (`FOUR_TIER_QUALITY_FLAG = 'four-tier-quality'`), passing `setQualityPreset` & initial `qualityPreset` into `mountUi(...)` ONLY when `'four-tier-quality'` is active on `app` (falling back safely to `app.setQuality(QUALITY_PRESET_BASE[preset])` via optional `'setQualityPreset' in app` / `'qualityPreset' in app` checks so it compiles independently of `#4654` merge order) and subscribing to `app.onQualityChange` to forward live `qualityPreset` updates.
5. **Tests:**
   - Added Node & Chromium browser coverage in `packages/ui/src/panels/options/{panel.test,panel.browser.test}.ts`, `packages/ui/src/panels/mobile-menu/panel.test.ts`, and `apps/web/src/flags/ui-onboarding-and-privacy.test.ts`.

## Checks & measurements

- `biome check --write` on all 9 code/test files (`0` issues), `tsc --noEmit` (`@arcward/ui`, `@arcward/web`), targeted 10x repeated Node Vitest (`options/panel.test.ts` + `mobile-menu/panel.test.ts`: `11/11` x10; `ui-onboarding-and-privacy.test.ts` + `bundle-diet.test.ts`: `5/5` x10): PASS.
- Pending off-GPU `pnpm check --browser=none --no-shared-browser` + Draft PR audit and `[gpu-lock]` full `pnpm check`.
