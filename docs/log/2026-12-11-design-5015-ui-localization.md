# 2026-12-11 — Design, accepted decisions, and task specs for UI localization & device keys (#5015)

- **Agent:** Antigravity (Gemini)
- **Issue:** #5015
- **Branch:** `antigravity/design-5015-ui-localization`

## Summary

Following Paul's decisions on 2026-12-11 (`#5014` device-aware key labels + `#5015` built-in UI language localization), authored the design document, two accepted decision records, and three concrete implementation task specs so agents can pick up UI localization cleanly in parallel waves.

## Files added / updated

- `docs/design/63-localization-and-device-keys.md` — Documents the shipped device/keyboard-layout key label architecture (`#5014` / PR #5062) and the planned UI language localization architecture (`t()` message catalog, lazy-loaded locale chunks, zero-ICU `'en'` fast path in `format.ts`, `arcward.locale.v1` persistence, `<html lang>`/`dir`, Options language picker, and boundary with Chrome's on-device `Translator` API).
- `docs/design/README.md` — Added entry for `63-localization-and-device-keys.md`.
- `docs/decisions/2026-12-11-device-localized-key-labels.md` — Accepted decision record (Paul, 2026-12-11) for platform modifier labels + Chrome `KeyboardLayoutMap` + canonical `aria-keyshortcuts`.
- `docs/decisions/2026-12-11-ui-language-localization.md` — Accepted decision record (Paul, 2026-12-11) for built-in message catalog + `Intl` formatting + Options language picker.
- `docs/tasks/ui-i18n-core.md` — Wave 19 task spec (`packages/ui`: `t()` runtime, English catalog, locale-aware `format.ts`).
- `docs/tasks/ui-i18n-locales.md` — Wave 20 task spec (`packages/ui`: lazy-loaded `es`, `fr`, `de`, `ja` packs + parity tests).
- `docs/tasks/web-i18n-picker.md` — Wave 21 task spec (`apps/web`: `arcward.locale.v1` save-registry entry, Options language picker, `?flags=ui-i18n` rollout).

## Checks

- `pnpm check` (repo checks including `decisions`, `task files`, `layers`, `imports`, etc.) recorded on the pull request comment.
