# 2026-12-11: web-i18n-picker (#5261)

Antigravity (`render-trees`, Gemini). Part 3 of Design 63 UI Language Localization
(`docs/tasks/web-i18n-picker.md`), staged strictly inside `apps/web` behind `?flags=ui-i18n`
(off by default) with `+0 B` bare-`/` startup overhead and zero overlap with `packages/ui/**`,
`PR #5248`, `PR #5251`, or `PR #5253`.

## What was built

- `apps/web/src/i18n/ui-i18n-mirror.ts`: temporary local mirror matching `@arcward/ui`'s
  `PR #5248` (`#5245` `ui-i18n-core`) and `PR #5251` (`#5249` `ui-i18n-locales`) exact API
  (`SUPPORTED_LOCALES`, `LOCALE_LABELS`, `resolveSupportedLocale`, `getActiveLocale`,
  `setActiveLocale`, `onLocaleChange`, `t`, `tForLocale`, `registerDefaultLocaleLoaders`).
  Only loaded dynamically behind `?flags=ui-i18n` and designed for a single-file delete once
  `#5248` + `#5251` merge onto `main`.
- `apps/web/src/i18n/locale-store.ts`: `LOCALE_STORAGE_KEY = 'arcward.locale.v1'`,
  `LOCALE_CHANGE_EVENT = 'arcward:locale-change'`, `SecurityError`/`QuotaExceededError`-safe
  `loadLocalePreference` / `saveLocalePreference`, `<html lang>` / `<html dir>` sync, and
  `CustomEvent` broadcast.
- `apps/web/src/i18n/dom-translator.ts`: additive pure-DOM (`textContent`-only, zero
  `innerHTML` or `!important`) Options Language selector (`Auto (Browser)`, `English`,
  `Español`, `Français`, `Deutsch`, `日本語`) with WCAG 2.2 AA contrast, `:focus-visible`,
  `@media (forced-colors: active)`, and Clean View suppression, plus `WeakMap`-snapshotted live
  label translation for Options, Help, Controls Guide, and Mode HUD with full restore on `stop()`.
- `apps/web/src/i18n/boot.ts` & `apps/web/src/flags/ui-i18n.ts`: lazy `?flags=ui-i18n` attachment
  with cross-tab `storage` listener and idempotent teardown.
- `apps/web/src/save-registry/stores.ts` & `README.md`: registered `arcward.locale.v1` and updated
  `flags:doc` (`275 flags, 134 on by default`).
- `apps/web/src/i18n/i18n.test.ts` & `i18n.browser.test.ts`: Node unit/lifecycle tests + Chromium
  live `en -> de -> ja -> auto` switching & `0 px` layout-overlap tests at `1440×900` and
  `390×844` (to be executed on our `[chromium-slot]` turn once `#5248` + `#5251` land).

## Checked

- `pnpm --filter @arcward/web flags:doc`: `flags-doc.test.ts` `4/4` PASS.
- `biome check`, `tsc --noEmit`: `0` warnings/errors.
- Node targeted tests: `i18n.test.ts` (`3/3`), `clean-view-coverage.test.ts` (`3/3`),
  `flags-doc.test.ts` (`4/4`), `bundle-diet.test.ts` (`5/5`), `save-registry/stores.test.ts`
  (`4/4`) — `19/19` PASS.
- Full `pnpm check --strict --browser=none` executed on staged commit prior to Draft PR push.
