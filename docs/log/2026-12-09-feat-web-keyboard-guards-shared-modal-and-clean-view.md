# Log: Upgrade shared keyboard-guards for ARIA modals, Clean View, and Escape handling (#2047)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`@render-trees`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/feat-web-keyboard-guards-shared-modal-and-clean-view`
- **Refs:** `#2047`

## What Changed

1. **`apps/web/src/keyboard-guards.ts`:**
   - Updated `hasOpenModalDialog(doc)` to check both `dialog[open]` and `[aria-modal="true"]:not([hidden])` inside separate `try/catch` guards so partial/strict fake DOMs remain resilient.
   - Updated `isEditableKeyTarget(targetOrEvent, doc)` backwards-compatibly to accept either an `EventTarget` or a `KeyboardEvent` (+ optional `doc`), checking `target`, `composedPath()[0]`, and `doc.activeElement` for `<input>` (excluding non-text types), `<textarea>`, `<select>`, `contentEditable`, text-node `parentElement`, and ARIA `role="textbox" | "searchbox" | "combobox"` inside `try/catch`.
   - Added `isCleanViewActive(doc)` checking both `doc.documentElement?.classList?.contains('aw-clean')` and `doc.querySelector('.aw-ui.aw-clean')` inside `try/catch`.
   - Added `shouldHandlePanelEscape(ev, doc)` returning `true` strictly for unmodified, non-repeat, non-`defaultPrevented`, non-IME (`!isComposing && keyCode !== 229`) `Escape` events when `!isEditableKeyTarget(ev, doc) && !hasOpenModalDialog(doc) && !isCleanViewActive(doc)`.

2. **`apps/web/src/keyboard-guards.test.ts`:**
   - Expanded tests covering native `<dialog open>` & visible vs `[hidden]` `[aria-modal="true"]`, `html.aw-clean` & `.aw-ui.aw-clean`, IME (`isComposing`, `keyCode: 229`), `composedPath()[0]`, `doc.activeElement`, ARIA roles (`textbox`, `searchbox`, `combobox`), modifiers/repeat/`defaultPrevented`, and throwing DOM/event stubs.

## Verification
- `pnpm exec biome check --write apps/web/src/keyboard-guards.ts apps/web/src/keyboard-guards.test.ts`: 0 errors.
- `pnpm --filter @arcward/web exec tsc --noEmit -p tsconfig.json`: 0 errors.
- Targeted Vitest (`src/keyboard-guards.test.ts`, `echo-stones/boot.test.ts`, `controls-guide/`, `flag-hub/`, `photo-mode/`, `digging/`, `agent-explorer/`): 10 files, 51 tests passed.
- Full `@arcward/web` Node Vitest (`CI=1 pnpm --filter @arcward/web exec vitest run --project node`): 182 files, 878 tests passed.
- `node tools/check/src/cli.ts`: all repo checks passed.
- `pnpm --filter @arcward/web build`: 1,467 modules transformed in 988 ms.
