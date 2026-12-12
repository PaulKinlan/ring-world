# 2026-12-11: web-i18n-picker (#5261)

Antigravity (`render-trees`, Gemini). Part 3 of Design 63 UI Language Localization
(`docs/tasks/web-i18n-picker.md`), staged strictly inside `apps/web` behind `?flags=ui-i18n`
(off by default) with `+0 B` bare-`/` startup overhead and zero overlap with `packages/ui/**`.

## What was built

- Direct `@arcward/ui` integration (`PR #5248` + `PR #5251` both landed on `main`): temporary
  `ui-i18n-mirror.ts` removed and all `apps/web/src/i18n/**` modules import directly from
  `@arcward/ui`.
- `apps/web/src/i18n/locale-store.ts`: `LOCALE_STORAGE_KEY = 'arcward.locale.v1'`,
  `LOCALE_CHANGE_EVENT = 'arcward:locale-change'`, `SecurityError`/`QuotaExceededError`-safe
  `loadLocalePreference` / `saveLocalePreference`, `<html lang>` / `<html dir>` sync, and
  `CustomEvent` broadcast.
- `apps/web/src/i18n/dom-translator.ts`: additive pure-DOM (`textContent`-only, zero
  `innerHTML` or `!important`) Options Language selector (`Auto (Browser)`, `English`,
  `Español`, `Français`, `Deutsch`, `日本語`) with WCAG 2.2 AA contrast, `:focus-visible`,
  `@media (forced-colors: active)`, and Clean View suppression, plus `Map<Element, string>`-snapshotted
  live label translation for Options (including `button[data-opt-quality]`,
  `button[data-quality-preset]`, and `'Low (lighter)'`), Help, Controls Guide, and Mode HUD with
  full restore on `stop()`.
- `apps/web/src/i18n/boot.ts` & `apps/web/src/flags/ui-i18n.ts`: lazy `?flags=ui-i18n` attachment
  with cross-tab `storage` listener and idempotent teardown.
- `apps/web/src/save-registry/stores.ts` & `README.md`: registered `arcward.locale.v1` and updated
  `flags:doc` (`278 flags, 134 on by default`).
- `apps/web/src/i18n/i18n.test.ts` & `i18n.browser.test.ts`: Node unit/lifecycle tests + Chromium
  live `en -> de -> ja -> auto` switching, quality chip translation, and `0 px` layout-overlap
  tests at `1440×900` and `390×844` (`133 ms`).

## Checked

- `pnpm --filter @arcward/web flags:doc`: `flags-doc.test.ts` `4/4` PASS (`278 flags, 134 on by default`).
- `biome check`, `tsc --noEmit`: `0` warnings/errors.
- Targeted Node + Chromium tests: `i18n.test.ts` (`3/3`), `clean-view-coverage.test.ts` (`3/3`),
  `flags-doc.test.ts` (`4/4`), `save-registry/stores.test.ts` (`4/4`), `i18n.browser.test.ts` (`1/1`
  in Chromium).
- Full uncached `TURBO_FORCE=true pnpm check --strict` executed on the final commit before marking Ready.
