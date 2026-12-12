# 2026-12-11. Built-in UI language localization (message catalog + Intl + picker)

- Status: accepted
- Date: 2026-12-11
- Decided by: Paul (2026-12-11)

## Context

Alongside device-localized keyboard labels (`2026-12-11-device-localized-key-labels`), Arcward's UI chrome (HUD pills, Options modal, Help, Controls Guide, onboarding hints, and numeric/unit readouts) is English-only. We evaluated three options:

1. **Built-in message catalog (`t()` + `Intl` formatting)** with `navigator.languages` auto-detect, lazy-loaded starter locale packs (`en`, `es`, `fr`, `de`, `ja`), and an Options language picker.
2. **Chrome Built-in AI `Translator` API only** (limited to Chrome desktop with downloaded model; slower startup and unavailable on Safari/Firefox/offline).
3. **`Intl` numbers/dates only**, leaving UI text in English.

## Decision

Adopt **Option 1: built-in message catalog (`t()` + `Intl` formatting)** as specified in `docs/design/63-localization-and-device-keys.md`:

- Keep English (`en`) inline and tiny; lazy-load non-English locale packs (`es`, `fr`, `de`, `ja`) on demand so bare `/` cold-boot bundle size and startup latency do not regress.
- Auto-detect locale from `navigator.languages` by default (`'auto'`), with an explicit player override persisted in `localStorage` (`arcward.locale.v1`, registered in `save-registry`) and selectable in Options.
- Keep `packages/ui/src/format.ts` on its zero-ICU fast path for `'en'` and use cached `Intl.NumberFormat` instances for non-English locales.
- Start by publishing the design doc and concrete task specs (`ui-i18n-core`, `ui-i18n-locales`, `web-i18n-picker`), then implement incrementally behind `?flags=ui-i18n` before graduating to default-on.
- Reserve Chrome's on-device `Translator` API (`38-chrome-capabilities.md`) as an optional enhancement for dynamically generated prose (field notes, lore, sidekick text) rather than core UI chrome.

## Consequences

- Works across every WebGPU browser (Chrome, Safari, Firefox) and offline with zero external runtime dependencies.
- Enforces placeholder parity and key completeness across all locale packs via fast Node unit tests.
- All new UI strings in `packages/ui` and `apps/web` will migrate cleanly onto typed `MessageKey` lookups without ever using `innerHTML`.
