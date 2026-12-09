# 2026-12-09 — Fix #2744: World Lab forced-colors CSS (#2685) & Field Guide Escape/ARIA/DOM/HUD guards (#2687)

- **Tool / Model:** `[antigravity gemini-pro-next]` (`render-taa` swarm worker)
- **Issue:** Closes #2744 (post-merge follow-up for #2685 & #2687)
- **Branch:** `antigravity/fix-2744-world-lab-forced-colors-and-field-guide-hud`

## Summary of Changes

### 1. World Lab Forced-Colors Regression (`#2685` & `#2774`)
- **`packages/ui/src/panels/world-lab/panel.ts`**
  - Preserved all merged `#2774` World Lab v4 features while ensuring `@media (forced-colors: active)` contains zero hardcoded hex or `rgb()`/`rgba()` literals and covers both unpressed `.aw-ui button.aw-worldlab-showcase` / `button.aw-worldlab-showcase` (`ButtonFace`/`ButtonText`), pressed `button.aw-worldlab-showcase[aria-pressed="true"]` (`Highlight`/`HighlightText`), and `.aw-worldlab-cat-badge` (`Canvas`/`CanvasText`).
- **`packages/ui/src/panels/world-lab/panel.test.ts`**
  - Added regression assertions verifying `.aw-worldlab-gen-head` and `.aw-worldlab-cat-badge` live outside `@media (forced-colors: active)`, `.aw-worldlab-gen-head` is absent from `@media (forced-colors: active)`, zero hex/rgb literals appear inside `@media (forced-colors: active)`, and unpressed `button.aw-worldlab-showcase`, `.aw-worldlab-cat-badge`, and `.aw-worldlab-select` map to system colors.

### 2. Field Guide Keyboard Guards, `<dialog>` Sync, ARIA, DOM Safety & HUD Docking (`#2687`)
- **`apps/web/src/field-guide/entries.ts`**
  - Wired shared `isEditableKeyTarget`, `isCleanViewActive`, and `hasOpenModalDialog` from `../keyboard-guards.ts` (zero edits to `keyboard-guards.ts` or `packages/core`).
  - Hardened `shouldToggleFieldGuide` with `ev.keyCode === 229` IME guard, non-object guard, ARIA editable roles (`textbox`, `searchbox`, `combobox`), `contentEditable`, text-node `parentElement`, `composedPath()`, `doc.activeElement`, `html.aw-clean` / `.aw-ui.aw-clean`, `dialog[open]` / `[aria-modal="true"]:not([hidden])`, and `try/catch`-safe DOM lookups.
- **`apps/web/src/field-guide/boot.ts`**
  - Wired capture-phase `Escape` directly through shared `shouldHandlePanelEscape` (plus `preventDefault()` + `stopPropagation()`) via `makeModalGuardDoc`, which excludes Field Guide's own `<dialog>` while still yielding to any other open `dialog[open]` or visible `[aria-modal="true"]:not([hidden])`.
  - Added `<dialog>` `'close'` event listener (`onDialogClose`, cleaned up in `stop()`) with `if (dialogEl?.open) return;` stale-event guard so native/browser dismissal syncs `open = false`, clears `aria-modal`, updates `aria-expanded="false"`, emits `FIELD_GUIDE_EVENT`, and restores focus to the trigger pill only when Clean View is inactive (`!isCleanViewActive(doc)`).
  - Added full ARIA dialog attributes (`id="aw-field-guide-dialog"`, `aria-labelledby="aw-field-guide-title"`, `aria-describedby="aw-field-guide-sub"`, trigger `aria-controls="aw-field-guide-dialog"`, close/reset `aria-label`, and dynamic `aria-modal="true"` set only while open so closed dialogs never block `hasOpenModalDialog`).
  - Guarded all DOM accessors (`doc.head`, `doc.body`, `doc.documentElement`, `doc.getElementById`, `doc.querySelectorAll`, `doc.querySelector`, `dialogEl.getBoundingClientRect`, `pillBtn.focus`, `app.readLiveView`, `addEventListener`/`removeEventListener`, `setAttribute`) against stub/restricted DOM exceptions.
  - Docked `.aw-fg-host` cleanly at bottom-center (`bottom: 14px; left: 50%; transform: translateX(-50%); max-width: calc(100vw - 24px)`) well clear of `COMPASS`, `.aw-lock-hint`, `.aw-top-left`, and corner HUD panels on `<= 1280px` viewports, and added `@media (forced-colors: active)` system-color rules (`ui-hygiene.ts` clean: `0` `innerHTML`, `0` `!important`, `0` `.aw-ui[hidden]`).
- **`apps/web/src/field-guide/field-guide.test.ts` & `field-guide.browser.test.ts`**
  - Added unit regression coverage for `keyCode === 229`, ARIA editable roles, `contentEditable`, `activeElement`, `[aria-modal="true"]:not([hidden])`, `html.aw-clean`, throwing DOM accessors, capture-phase `Escape` guards, native `<dialog>` `'close'` sync, Clean View focus suppression, ARIA wiring, bottom-center dock CSS, and forced-colors hygiene.
  - Updated Chromium browser test to assert pill clearance off `COMPASS`, ARIA dialog attributes, dynamic `aria-modal`, and async native `dialog.close()` state sync.

## Verification

- `pnpm exec biome check packages/ui/src/panels/world-lab apps/web/src/field-guide`: PASS (`9` files, `0` issues)
- `pnpm --filter @arcward/ui exec tsc --noEmit -p tsconfig.json`: PASS (`0` errors)
- `pnpm --filter @arcward/web exec tsc --noEmit -p tsconfig.json`: PASS (`0` errors)
- `pnpm --filter @arcward/ui exec vitest run --project node src/panels/world-lab/`: PASS (`1/1` file, `4/4` tests)
- `pnpm --filter @arcward/web exec vitest run --project node src/field-guide/`: PASS (`1/1` file, `8/8` tests)
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/world-lab/panel.browser.test.ts`: PASS (`1/1` test)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/field-guide/field-guide.browser.test.ts`: PASS (`1/1` test)
- `node tools/check/src/cli.ts`: PASS (all `15` repo checks incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`)
- `pnpm --filter @arcward/web build`: PASS (`0` errors)
