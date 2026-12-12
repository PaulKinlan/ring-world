---
id: ui-i18n-core
title: "Lightweight UI i18n message catalog, t() runtime, and locale-aware format.ts"
milestone: M4
wave: 19
package: packages/ui
owns:
  - packages/ui/src/i18n/**
  - packages/ui/src/format.ts
  - packages/ui/src/format.test.ts
  - packages/ui/src/core/public.ts
depends_on:
  - core-contracts
critical_path: false
size: M
design:
  - 63-localization-and-device-keys.md
  - 30-accessibility.md
---

## Goal

Build the core zero-dependency UI localization runtime in `packages/ui/src/i18n/**` (`t()`, typed `MessageKey` catalog for English, `resolveSupportedLocale()`, `setActiveLocale()`, `onLocaleChange()`, and dynamic locale-pack loader hook) and make `packages/ui/src/format.ts` locale-aware while keeping bare-`/` English cold-boot cost unchanged (zero eager ICU initialization on `'en'`).

## Consumes

- `packages/ui/src/key-labels.ts` (`formatModifierKey`, `formatShortcut`) for composing localized prose with device-aware key legends.
- `packages/ui/src/dom.ts` (`setText`, `setAttr`) — pure DOM text assignment only, zero `innerHTML`.

## Produces

Exported via `packages/ui/src/core/public.ts` (and `@arcward/ui`):
- `SUPPORTED_LOCALES`, `type SupportedLocale`, `type LocalePreference`, `type MessageKey`, `type MessageVars`
- `EN_MESSAGES`: canonical English string table covering core HUD, Options, Help, World Lab, and unit/time labels
- `resolveSupportedLocale(preference, navigatorLanguages?)`: BCP-47 exact + primary-subtag resolution with `'en'` fallback
- `getActiveLocale()`, `setActiveLocale(locale)`, `registerLocaleLoader(locale, loader)`, `onLocaleChange(listener)`
- `t(key, vars?)`: safe dictionary lookup + single-pass `{var}` interpolation (falls back to `'en'`, never throws)
- Locale-aware `formatLength`, `formatDuration`, `formatGravity`, `formatScale`, `formatDayClock`, `formatMs`, `formatBytes` in `packages/ui/src/format.ts` (optional `locale` argument; zero-ICU fast path preserved for `'en'`).

## Steps

1. Write unit tests first in `packages/ui/src/i18n/i18n.test.ts` covering BCP-47 resolution (`fr-CA` -> `fr`, `zh-TW` -> `en` fallback), `{var}` interpolation, missing-key fallback, `onLocaleChange` subscribe/unsubscribe isolation, and async `setActiveLocale` race cancellation (latest call wins).
2. Implement `packages/ui/src/i18n/types.ts`, `packages/ui/src/i18n/en.ts`, `packages/ui/src/i18n/runtime.ts`, and `packages/ui/src/i18n/index.ts`.
3. Update `packages/ui/src/format.ts` and `packages/ui/src/format.test.ts` so non-English locales use cached `Intl.NumberFormat` + localized unit strings from `t()` while `'en'` retains its zero-ICU fast path and identical output.
4. Re-export the public i18n API from `packages/ui/src/core/public.ts`.
5. Wire core HUD and Options strings in a follow-up or inside the panels owned by `web-i18n-picker`.

## Definition of done

- `pnpm --filter @arcward/ui lint`, `typecheck`, Node tests, and Chromium browser tests pass.
- `pnpm check` passes (including `exports`, `no-innerhtml`, `ui-hygiene`).
- `t()` lookup benchmark < 0.001 ms/call in Node; English `format.ts` path makes 0 `Intl.NumberFormat` allocations during typical HUD updates.
- Pure library with no visible bare-`/` default DOM change (recorded in session log).

## Out of scope

- Non-English locale translations (`es`, `fr`, `de`, `ja`) — owned by `ui-i18n-locales`.
- Options modal language picker, `localStorage` persistence (`arcward.locale.v1`), `<html lang>`/`dir`, and `apps/web` overlay wiring — owned by `web-i18n-picker`.
- On-device AI translation of procedural field notes/lore (`49-field-notes-from-a-photo.md`).
