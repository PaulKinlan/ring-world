# 63. Localization and Device-Aware Key Labels

Status: **decided** (device-localized key labels shipped in PR #5062; UI language localization planned via `ui-i18n-core`, `ui-i18n-locales`, and `web-i18n-picker`).
Decisions: [2026-12-11-device-localized-key-labels.md](../decisions/2026-12-11-device-localized-key-labels.md), [2026-12-11-ui-language-localization.md](../decisions/2026-12-11-ui-language-localization.md).
Related: [26-input-and-devices.md](26-input-and-devices.md), [30-accessibility.md](30-accessibility.md), [38-chrome-capabilities.md](38-chrome-capabilities.md).

## Why

Arcward is a browser-first world that runs across macOS, Windows, Linux, Chromebooks, tablets, and phones, and across players who do not use US-QWERTY keyboards or English system locales:

1. **Device & keyboard layout mismatch.** Telling a MacBook player to `"Hold Alt to peek"` or press `Alt+Shift+O` names a key that does not exist on Apple keyboards (`Option ⌥`), and telling an AZERTY player to press `W` to move forward names the wrong printed legend (`Z`).
2. **UI language.** HUD controls, Options, Help, Controls Guide, onboarding hints, and formatted numbers/units are currently hardcoded in English (`en-US`).

Both concerns belong in `@arcward/ui` + `@arcward/web` without adding startup bundle weight or per-frame runtime cost.

---

## Part 1: Device-Localized Key Labels (Shipped in #5014 / PR #5062)

### Rules

- **Physical codes for gameplay, localized labels for display.** Input bindings stay keyed by physical `KeyboardEvent.code` (`KeyW`, `AltLeft`, `Digit3`) so movement and hotkeys work consistently on any layout (`26-input-and-devices.md`).
- **Platform modifier mapping.**
  - Apple platforms (`macOS`, `iPadOS`, `iOS` — detected via `navigator.userAgentData.platform`, falling back to `navigator.platform` and `navigator.userAgent`):
    - Standalone labels: `Option (⌥)`, `Command (⌘)`, `Control (⌃)`, `Shift (⇧)`
    - Compound shortcuts: `⌥ Option+Shift+O`, `⌘ Command+K`, `⌃ Control+Shift+P`
    - Special keys: `Enter` -> `Return`, `Backspace` -> `Delete`
  - Windows / Linux / ChromeOS: `Alt`, `Ctrl`, `Meta`, `Shift`, `Enter`, `Backspace`.
- **Keyboard layout detection.** On Chromium browsers that support `navigator.keyboard.getLayoutMap()`, physical keys (`KeyW`, `KeyA`, `KeyS`, `KeyD`, etc.) hydrate lazily via `primeKeyboardLayoutMap()` so AZERTY displays `Z/Q/S/D` and QWERTZ displays `W/A/S/D` + `Y`/`Z` accurately. Unsupported browsers or denied contexts fall back silently to QWERTY legends.
- **Canonical accessibility attributes.** Per WAI-ARIA 1.2, `aria-keyshortcuts` MUST stay canonical (for example `aria-keyshortcuts="Alt+Shift+O"`). Only visible `<kbd>` text, `title`, and spoken/visible hints use localized labels.
- **Cold-boot budget.** Launcher stubs that intentionally avoid importing `@arcward/ui` use the tiny zero-dependency `localizeShortcutLabel()` helper in `apps/web/src/keyboard-guards.ts`. Full UI panels use `formatModifierKey`, `formatPhysicalKey`, `formatShortcut`, and `primeKeyboardLayoutMap` from `@arcward/ui`.

---

## Part 2: UI Language Localization (i18n)

### Design Principles

1. **Zero bare-`/` English startup bloat.** The default English (`en`) message catalog is tiny and synchronous. Non-English locale packs (`es`, `fr`, `de`, `ja`, and future locales) are lazy-loaded dynamic ESM chunks (`import('./locales/fr.ts')`) fetched only when the resolved locale is non-English.
2. **Zero per-frame allocation.** `mountUi()` already throttles DOM updates to `<= 4 Hz` and only writes when values change. Translated strings are plain dictionary lookups (`catalog[key]`) with lightweight `{var}` interpolation — no heavy runtime parser, no ICU compiler bundle.
3. **Preserve lazy `Intl` startup discipline.** `packages/ui/src/format.ts` intentionally avoids eager `Intl.NumberFormat` construction at module load on English (`en`) so cold boot does not pay ICU initialization upfront. For non-English locales, `Intl.NumberFormat` / `Intl.DateTimeFormat` instances are lazily constructed and cached per `(locale, optionsKey)` on first formatted call.
4. **Pure DOM safety.** All translated text is assigned via `textContent` / `setText` / `setAttr` — never `innerHTML` (enforced by the repo's `no-innerhtml` check).
5. **Logical CSS for RTL readiness.** New and updated panel styles prefer logical CSS properties (`margin-inline-start`, `padding-inline`, `text-align: start`) and respect `<html lang="..." dir="ltr|rtl">`, so future RTL locales (`ar`, `he`) lay out cleanly without rewriting panel stylesheets.

### Locale Resolution Order

1. Explicit player override stored in `localStorage` under `arcward.locale.v1` (registered in `apps/web/src/save-registry/stores.ts`), OR `'auto'` (default).
2. When `'auto'`: walk `navigator.languages` (falling back to `navigator.language`), matching exact BCP-47 tag first (`fr-CA` -> `fr-CA`), then primary language subtag (`fr-CA` -> `fr`).
3. Fallback: `'en'`.

Every key lookup `t(key, vars?)` checks:
1. Active locale catalog (if loaded).
2. English (`en`) catalog.
3. Key literal (never returns `undefined` or throws).

### Message Catalog & API (`@arcward/ui`)

```ts
export type SupportedLocale = 'en' | 'es' | 'fr' | 'de' | 'ja';
export type LocalePreference = 'auto' | SupportedLocale;

export type MessageKey = keyof typeof EN_MESSAGES;
export type MessageVars = Readonly<Record<string, string | number>>;

export function resolveSupportedLocale(
  preference: LocalePreference,
  navigatorLanguages?: readonly string[],
): SupportedLocale;

export function getActiveLocale(): SupportedLocale;
export function setActiveLocale(locale: SupportedLocale): Promise<void>;
export function onLocaleChange(listener: (locale: SupportedLocale) => void): () => void;

export function t(key: MessageKey, vars?: MessageVars): string;
```

- **Namespaced keys:** `<surface>.<element>`, e.g. `hud.holdModifierToPeek`, `options.title`, `options.audioMute`, `options.language`, `controls.searchPlaceholder`, `help.title`.
- **Interpolation:** `{name}` placeholders replaced safely without regex backtracking (single pass over `{key}` tokens). Device key labels compose directly with `t()`:
  ```ts
  t('hud.holdModifierToPeek', { key: formatModifierKey('Alt', { nav }) })
  ```
- **Locale completeness test:** A deterministic Node test in `packages/ui` verifies that every non-English locale pack defines every key in `EN_MESSAGES`, contains no unknown keys, and preserves the exact same `{placeholder}` variable names as the English string.

### Number, Unit & Time Formatting (`packages/ui/src/format.ts`)

- `formatLength`, `formatDuration`, `formatGravity`, `formatScale`, `formatDayClock`, `formatMs`, and `formatBytes` read `getActiveLocale()` (or accept an optional `locale` parameter for deterministic tests).
- When `locale === 'en'`, existing zero-ICU fast paths stay untouched so bare-`/` cold-boot budgets do not regress.
- When `locale !== 'en'`, cached `Intl.NumberFormat(locale, ...)` formats decimals/thousands and unit strings come from the active message catalog (`unit.m`, `unit.km`, `unit.millionKm`, `unit.s`, `unit.min`, `unit.h`, `unit.days`, `scale.paused`).

### Options Picker & Document Wiring (`apps/web`)

- Adds a **Language** selector (`Auto (Browser)`, `English`, `Español`, `Français`, `Deutsch`, `日本語`) inside the Options modal (`packages/ui/src/panels/options/panel.ts`) and wires persistence + live updates in `apps/web`:
  - Persists to `localStorage` (`arcward.locale.v1`, registered in `apps/web/src/save-registry/stores.ts`).
  - Updates `document.documentElement.lang` and `document.documentElement.dir`.
  - Dispatches `arcward:locale-change` so mounted `@arcward/ui` panels and web overlays refresh visible labels live without reloading the page or dropping WebGPU/sim state.
- **Feature flag rollout:** Shipped incrementally behind `?flags=ui-i18n` until core HUD, Options, Help, and Controls Guide strings are covered and verified on desktop and phone layouts (no text truncation or HUD overlap under 1.35x German/French string expansion), then graduated to default-on.

### Relationship to Chrome Built-in AI Translator (#4801)

- **Static UI chrome** (buttons, menus, shortcuts, settings, warnings, a11y labels) always uses the curated built-in message catalog so it works offline, on Safari/Firefox, with zero model download delay and exact terminology.
- **Dynamic / procedural text** (generated field-guide entries, naturalist photo notes from `49-field-notes-from-a-photo.md`, AI sidekick dialogue from `39-ai-sidekicks.md`) can optionally layer Chrome's on-device `Translator` API (`38-chrome-capabilities.md`) when the active UI locale is non-English and on-device translation is available.

---

## Rollout Plan

1. **Task `ui-i18n-core`** (`packages/ui`): Build the lightweight i18n runtime (`t()`, locale resolution, subscription bus, lazy loader), extract English strings for core HUD / Options / Help / Controls, and make `format.ts` locale-aware without regressing English startup speed.
2. **Task `ui-i18n-locales`** (`packages/ui`): Add lazy-loaded starter locale packs (`es`, `fr`, `de`, `ja`) plus placeholder-parity and key-completeness Node tests and pseudo-locale (`qps` / 1.35x expansion) layout overflow checks.
3. **Task `web-i18n-picker`** (`apps/web`): Register `arcward.locale.v1` in `save-registry`, wire startup locale auto-detection + `<html lang>`/`dir`, expose the Options Language picker behind `?flags=ui-i18n`, and localize web overlays (`controls-guide`, `options-drawer`, `sound-mixer`, and default-on HUD pills).
