---
id: ui-i18n-locales
title: "Starter lazy-loaded UI locale packs (es, fr, de, ja) and parity tests"
milestone: M4
wave: 20
package: packages/ui
owns:
  - packages/ui/src/i18n/locales/**
depends_on:
  - ui-i18n-core
critical_path: false
size: M
design:
  - 63-localization-and-device-keys.md
  - 30-accessibility.md
---

## Goal

Author the lazy-loaded starter locale packs (`es`, `fr`, `de`, `ja`) plus a pseudo-locale test helper (1.35x expansion with accented glyphs) in `packages/ui/src/i18n/locales/**`, register their dynamic import loaders, and add deterministic parity tests guaranteeing 100% key coverage and placeholder consistency with `EN_MESSAGES`.

## Consumes

- `EN_MESSAGES`, `type MessageKey`, `type SupportedLocale`, `registerLocaleLoader`, `setActiveLocale`, `t` from `ui-i18n-core`.

## Produces

- Lazy-loaded locale modules:
  - `packages/ui/src/i18n/locales/es.ts` (Spanish)
  - `packages/ui/src/i18n/locales/fr.ts` (French)
  - `packages/ui/src/i18n/locales/de.ts` (German)
  - `packages/ui/src/i18n/locales/ja.ts` (Japanese)
- `packages/ui/src/i18n/locales/register.ts` (`registerDefaultLocaleLoaders()`) using dynamic `import('./es.ts')` etc. so Vite splits each locale into its own async chunk.
- `packages/ui/src/i18n/locales/parity.test.ts` validating key completeness, zero unknown keys, exact `{placeholder}` variable sets, and reasonable length bounds.

## Steps

1. Write `packages/ui/src/i18n/locales/parity.test.ts` first: for every non-English locale in `SUPPORTED_LOCALES`, assert `Object.keys(pack)` matches `Object.keys(EN_MESSAGES)` exactly, every value is a non-empty string, and every `{var}` placeholder matches the English string's placeholder set.
2. Author accurate, concise game-UI translations in `es.ts`, `fr.ts`, `de.ts`, and `ja.ts` (keeping HUD pill labels compact for 1440×900 desktop and 390×844 phone widths).
3. Implement `registerDefaultLocaleLoaders()` with dynamic ESM imports so bare-`/` English builds do not eagerly download non-English chunks.
4. Add a browser overflow check (using German or pseudo-expanded strings) confirming no zero-overlap regression on `.aw-top-right` / `.aw-sheet`.

## Definition of done

- `pnpm --filter @arcward/ui lint`, `typecheck`, Node tests, and Chromium browser tests pass.
- `pnpm --filter @arcward/web build` emits separate async chunks for `es`, `fr`, `de`, `ja` (0 extra bytes in the English bare-`/` initial entry chunk).
- `pnpm check` passes.

## Out of scope

- Core `t()` runtime and `format.ts` — owned by `ui-i18n-core`.
- Options language picker UI, `save-registry`, and `apps/web` wiring — owned by `web-i18n-picker`.
