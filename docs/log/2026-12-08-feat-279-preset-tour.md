# M1 Interactive 5-Preset Guided Tour (`?tour=1`) (#279)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Date:** 2026-12-08
- **Issue:** Closes `#279`

## Changes

- **Guided Tour controls in `ring-picker` (`packages/ui/src/panels/ring-picker/tour.ts`, `panel.ts`):**
  - Added canonical 5-preset ordering (`Great -> Orbital -> Tuned -> Small -> Bishop`), Prev/Next stepping, Exit, Ground (`?look=20,-5`) / Arch (`?look=0,40`) 1-click view toggle, and live Morning (`0.4`) / Noon (`0.5`) / Dusk (`0.72`) / Night (`0.0`) time-of-day bookmark chips (instant `api.setTimeOfDay` without reloading).
  - Activated via `?tour=1` or the `Tour` button inside `ring-picker`, suppressed cleanly in `H` clean-view alongside the `.aw-ui` areas.
- **`apps/web/src/flags/ui-onboarding-and-privacy.ts`:**
  - Captures `?tour=1` into `sessionStorage` before boot URL canonicalisation and preserves `?tour=1` across in-app preset navigations.
- **`demos/m1-stand-on-the-ring/README.md`:**
  - Documented the `?tour=1` interactive tour link and ring-panel `Tour` entry point.

## Checks

- `pnpm exec biome check packages/ui/src/panels/ring-picker apps/web/src/flags/ui-onboarding-and-privacy.ts` (`0` errors)
- `pnpm exec turbo run typecheck --concurrency=3` (`25/25`)
- `node tools/check/src/cli.ts` (`passes`)
- `pnpm --filter @arcward/ui exec vitest run --project node` (`ring-picker/tour.test.ts` **3/3**)
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/ring-picker/panel.browser.test.ts src/a11y.browser.test.ts src/mount.browser.test.ts`: **3/3 files, 25/25 PASS in `3.76 s`** (`ring-picker/panel.browser.test.ts` `6/6` `24 ms`, `a11y` `3/3` `144 ms`, `mount` `16/16` `ui panel ring-picker: 0.0002 ms per frame`)
- `pnpm --filter @arcward/web exec vitest run --project node` (`18/18` files)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/ui-onboarding-and-privacy.browser.test.ts`: **1/1 file, 9/9 PASS in `1.77 s`**
