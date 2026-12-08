# 2026-12-08: `@arcward/ui` `switchPreset`, Keep view toggle, and `1`–`9` hotkeys (`#179` PR 1/2)

Author: `[antigravity hydrogen-l-tf-xhigh]`
Issue: `#179` (`Refs #179` — PR 1/2 in `@arcward/ui`)
Spec: `docs/tasks/instant-class-switch.md`
Branch: `antigravity/feat-179-ui-instant-switch`

## Summary

Implemented the `@arcward/ui` contract, `"Keep view"` toggle, and dynamic `1`–`9` preset hotkeys specified in `docs/tasks/instant-class-switch.md` (`#179` PR 1/2):

- **`packages/ui/src/types.ts` (`UiApi`):** Added optional `switchPreset?(ringClass: RingClass, opts: { preserveView: boolean }): void`. Preserves full backwards compatibility (`navigate` fallback when absent).
- **`packages/ui/src/panels/ring-picker/panel.ts` (`ring-picker`):**
  - Added a `"Keep view"` `<input type="checkbox">` + `<label for>` toggle defaulted to checked (`true`) when `api.switchPreset` is provided (hidden when `switchPreset` is omitted; re-synced on `render()` to honor post-mount `api` callback mutation).
  - Styled `.aw-keep-view` cleanly inside `.aw-p-ring-picker` with `max(24px, 1.85em)` WCAG 2.2 AA touch target dimensions, `@media (prefers-reduced-motion: reduce)`, and `@media (forced-colors: active)` support.
  - When `"Keep view"` is checked and `api.switchPreset` is provided, preset dropdown changes call `api.switchPreset(select.value, { preserveView: true })` without navigating. Unchecking `"Keep view"` falls back to `navigate()`; `"New world"` always navigates cleanly.
- **`packages/ui/src/mount.ts` (`mountUi`):**
  - Bound `1`–`9` (`Digit1`..`Digit9` or key-only `'1'`..`'9'`) dynamically via `orderedTourPresets(api.presets)[index]` (never hardcoding ring class IDs per `2026-12-08-open-ring-classes`), invoking `api.switchPreset(preset.id, { preserveView: true })` when present.
  - Wired `onOverlayKey` + `onKey` to work seamlessly while focus sits on non-editable overlay buttons/checkboxes, while ignoring modifiers (`ctrlKey`, `metaKey`, `altKey`, `shiftKey`), repeats, editable inputs (`INPUT`, `TEXTAREA`, `SELECT`, `isContentEditable`), open `<dialog open>`, clean view (`.aw-ui.aw-clean`), and `?flags=shader-debug` (both `state.address.flags` and `location.search` tokens).
- **Tests:**
  - `packages/ui/src/panels/ring-picker/panel.browser.test.ts`: Tests for hidden/fallback mode when `switchPreset` is omitted, default-checked `"Keep view"` live switch behavior, unchecked full navigation, and `New world` navigation.
  - `packages/ui/src/mount.browser.test.ts`: Tests for dynamic ordering via `orderedTourPresets`, out-of-range digits, overlay button/checkbox focus routing, missing `switchPreset`, modifiers/repeat, editable elements, `<dialog open>`, `.aw-clean`, and `?flags=shader-debug`.
  - `packages/ui/src/a11y.browser.test.ts`: WCAG 2.2 AA audit of visible `"Keep view"` control at `1x` and `0.75x` scales + frame update budget check.

## Verification

- `pnpm --filter @arcward/ui test` (Mac GPU lock `#1989`, released `#1990`):
  - **32 passed (32)** files, **191 passed (191)** tests (`4.23s` total):
    - Node suite: `13/13` files, `61/61` tests
    - Browser (`chromium-isolated`): `19/19` files, `130/130` tests (incl. `a11y.browser.test.ts` `5/5`, `mount.browser.test.ts` `18/18`, `ring-picker/panel.browser.test.ts` `9/9`)
    - Measured budgets: `ui` `0.131 ms/pass` (`0.0087 ms/frame` vs `< 1 ms` budget), `ring-picker` `0.0005 ms/frame` (vs `< 0.2 ms` budget), `keep-view` `0.019 ms/update`, `atlas` median `0.125 ms`.
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm lint` (`biome check .`): PASS (`Checked 1242 files in 311ms`, `0` errors)
- `pnpm exec turbo run typecheck --affected`: PASS (`@arcward/ui` + `@arcward/web`, `2/2` tasks in `917ms`)
- `pnpm --filter @arcward/web build`: PASS (`built in 504ms`, `@arcward/worldgen` stays lazy)
