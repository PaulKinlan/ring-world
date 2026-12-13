# 2026-12-13 — M3 Living Ring Player Options Switches (#5582)

Refs `#4853`, `#5582`. Implements Paul's accepted Option A decision
(`docs/decisions/2026-12-13-m3-living-ring-graduation.md`) in the Unified Options Drawer.

## Changes

- **`apps/web/src/options-drawer/packs.ts`:** Extracted Wave 1–3, Field Exploration Pack, and
  Ring Travel Pack flag lists and added `LIVING_RING_OPTION_FLAGS` (`fauna`, `weather-coupled`,
  `weather-precip`, `caves-lighting`, `season-look`) excluding demoted opt-in extras
  (`migration-flocks`, `terminator-weather`, `overview-plants`).
- **`apps/web/src/options-drawer/storage.ts` & `styles.ts`:** Extracted `arcward.options.v1`
  normalization/storage helpers and `OPTIONS_DRAWER_CSS` out of `preferences.ts` and `boot.ts`
  so every module stays cleanly modular and well within source-size ratchets.
- **`apps/web/src/options-drawer/preferences.ts`:** Added `fauna`, `season-look`, and
  `caves-lighting` switches (`category: 'world-visuals'`, `defaultOn: true`, `applyMode: 'reload'`)
  alongside `weather-coupled` and `weather-precip`. Updated `resolveEffectiveOptionEnabled` and
  `buildOptionsReloadFlagList` to honor explicit URL overrides (`?flags=fauna` / `no-fauna`),
  umbrella opt-outs (`?flags=no-living-ring` / `-living-ring` / `no-render-hifi`), and `?q=low`
  low-start skips without silently re-enabling skipped or demoted layers.
- **`apps/web/src/options-drawer/boot.ts`:** Computed `lowStart` via `startsOnLowQuality` and
  forwarded `{ lowStart, pendingReloadFlags }` to option resolution and reload-URL construction.
- **`apps/web/src/options-drawer/options-drawer.test.ts` & `options-drawer.browser.test.ts`:**
  Added Node and Chromium DOM + `localStorage` tests covering catalog parity, demoted-extras
  exclusion, off/on reload persistence, explicit URL override precedence, `no-living-ring`, and
  `?q=low` skip preservation.

## Checks

- Pending full `pnpm check --strict --browser=none` and `[chromium-slot]` `pnpm check --strict`.
