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
- Uncached CI-gate **`pnpm check passed on 5c1c0f0b5 in 49 s`** (merged latest `origin/main` `d3fb9b0ec` incl. `#4654` Step 2a):
  - `repo checks`: `17/17` passed
  - `typecheck, lint, Node tests, and build (affected)`: `@arcward/ui:test:node` **`62/62` files / `302/302` tests**, `@arcward/web:test:node` **`254/254` files / `1465/1465` tests**, `@arcward/web:build` PASS
  - `browser tests (@arcward/ui, @arcward/web)` (`34.4 s`):
    - `@arcward/ui:test:browser`: **`50/50` files / `274/274` tests** (incl. `options/panel.browser.test.ts`, `mount.browser.test.ts`, `a11y.browser.test.ts`)
    - `@arcward/web:test:browser`: `chromium-isolated` **`91/91` files / `240/240` tests**, `chromium` (`vitest.copy.config.ts`) **`22 passed | 1 skipped (23)` files / `72 passed | 2 skipped (74)` tests** (`skeleton-shared.browser.test.ts` pre-existing copy-fallback skip).
- Cached re-run on final log commit: verified via `pnpm check` before pushing (`.git/arcward-check-receipt.json` verified by pre-push hook).
