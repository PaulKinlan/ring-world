---
id: web-i18n-picker
title: "Options language picker, locale persistence, and web HUD localization (?flags=ui-i18n)"
milestone: M4
wave: 21
package: apps/web
owns:
  - apps/web/src/i18n/**
  - apps/web/src/flags/ui-i18n.ts
depends_on:
  - ui-i18n-core
  - ui-i18n-locales
critical_path: false
size: M
design:
  - 63-localization-and-device-keys.md
  - 30-accessibility.md
  - 48-keep-your-world.md
---

## Goal

Wire UI language localization end-to-end in `apps/web` behind `?flags=ui-i18n`: auto-detect the player's browser language (`navigator.languages`), persist explicit overrides in `localStorage` under `arcward.locale.v1` (registered in `save-registry`), synchronize `<html lang>` and `dir`, add the **Language** picker to Options, and refresh core HUD / Help / Controls Guide / Options Drawer labels live without reloading.

## Consumes

- `SUPPORTED_LOCALES`, `resolveSupportedLocale`, `getActiveLocale`, `setActiveLocale`, `onLocaleChange`, `t` from `@arcward/ui` (`ui-i18n-core`).
- `registerDefaultLocaleLoaders` from `@arcward/ui` (`ui-i18n-locales`).
- `apps/web/src/save-registry/stores.ts` (register `arcward.locale.v1` so `completeness.browser.test.ts` stays green).

## Produces

- `apps/web/src/i18n/boot.ts`: `attachUiI18n(app)` hydrating `arcward.locale.v1`, registering lazy locale loaders, updating `document.documentElement.lang` / `dir`, broadcasting `arcward:locale-change`, and cleanly reverting on `stop()`.
- `apps/web/src/flags/ui-i18n.ts`: `?flags=ui-i18n` feature flag (OFF by default until all core panels pass 1440×900 desktop & 390×844 mobile zero-overlap verification in `es`/`fr`/`de`/`ja`).
- Language selector control in Options (`Auto (Browser)`, `English`, `Español`, `Français`, `Deutsch`, `日本語`) with WCAG 2.2 AA contrast and keyboard navigation.

## Steps

1. Register `arcward.locale.v1` in `apps/web/src/save-registry/stores.ts` (note: keep registry entry minimal and verified by `completeness.browser.test.ts`).
2. Write unit tests in `apps/web/src/i18n/i18n.test.ts` covering storage read/write (`SecurityError` / `QuotaExceededError` safe), `'auto'` vs explicit locale override, `<html lang>`/`dir` sync, `arcward:locale-change` dispatch, and idempotent `stop()`.
3. Implement `apps/web/src/i18n/boot.ts` and `apps/web/src/flags/ui-i18n.ts`.
4. Add a Chromium browser test (`apps/web/src/i18n/i18n.browser.test.ts`) verifying switching `en -> de -> ja -> auto` updates Options, Help, and Controls Guide labels live with 0 px HUD overlap at 1440×900 and 390×844.
5. Verify `?flags=ui-i18n` on the Cloudflare Worker preview URL.

## Definition of done

- `pnpm check` passes (including `save-registry/completeness.browser.test.ts` and `no-innerhtml`).
- Flag OFF by default incurs 0 extra bytes on bare `/` initial entry bundle and 0 DOM nodes.
- Switching languages updates visible UI in < 100 ms without dropping WebGPU, sim, or audio state.
- Verified on the preview URL behind `?flags=ui-i18n`.

## Out of scope

- Translating dynamically generated lore / naturalist photo notes via Chrome Built-in AI `Translator` (tracked separately under `38-chrome-capabilities.md` / `49-field-notes-from-a-photo.md`).
- RTL-specific Arabic/Hebrew locale packs (the `dir="rtl"` attribute and logical CSS groundwork are prepared here; RTL packs will follow in a separate locale task).
