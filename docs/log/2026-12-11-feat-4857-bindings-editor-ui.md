# 2026-12-11 — Options Key, Mouse & Gamepad Rebinding Editor UI (`Refs #4857` Slice 4)

- **Date:** 2026-12-11
- **Tool / Model:** Antigravity (`gemini-flash-next`, swarm role `player-controller`)
- **Issue:** `Refs #4857` (Slice 4: custom Keyboard, Mouse & Gamepad Bindings Editor in Options + local storage + Controls Guide sync)
- **Branch:** `antigravity/feat-4857-bindings-editor-ui` (off `origin/main` `eb7c8d34c`, post `PR #5016` & `PR #5023`)

## Summary of Changes

1. **`apps/web/src/options-drawer/bindings-editor.ts` & `apps/web/src/skeleton/wire.ts`:**
   - Added a self-contained lazy Options UI module (`attachBindingsEditorOptions`, `mountBindingsEditorSection`) mounted via `MutationObserver` on `dialog.aw-opt-dialog` (covering both `#aw-options-drawer-dialog` and `@arcward/ui` `.aw-opt-grid` Options) with ref-counted styling (`#aw-bindings-editor-style`), WCAG 2.2 AA contrast, `forced-colors: active`, zero `innerHTML`, and zero `!important`.
   - Zero overlap with `PR #5032` (`options-drawer/{boot,preferences}.ts`, `app.ts`), `PR #5024` (`packages/ui/src/panels/options/panel.ts`), `PR #5037`, and `save-registry/stores.ts`; loaded asynchronously in `wire.ts` after `app.started` with `0 B` cold-boot impact.
   - Reads and persists compact `customBindings` (`{ version: 1, bindings }`) inside `arcward.options.v1` (enforcing `16_384 B` UTF-8 cap, `Object.hasOwn`, prototype-pollution guards, preserving all sibling option keys like `fovDeg`/`quality`/`uiScale`/`flagOverrides`, and deleting `customBindings` cleanly on reset to defaults).
   - Hydrates saved bindings onto `app.input` (`InputHandle.setBindings()`) on startup, handles interactive keyboard/mouse/gamepad capture (`Esc` cancels without closing `<dialog>`, conflict swap notices via `role="status"` `aria-live="polite"`, edge-detected RAF gamepad capture, per-action Reset, Reset All Bindings), and broadcasts `arcward:custom-bindings-change`.
2. **`apps/web/src/controls-guide/bindings.ts` & `apps/web/src/controls-guide/boot.ts`:**
   - Added `readControlsCustomBindings` and optional `customBindings` support in `buildControlGroups` + live `arcward:custom-bindings-change` / `storage` listeners in `attachControlsGuide` so Controls Guide rows and Markdown Cheat Sheet reflect custom keyboard and gamepad bindings automatically.
3. **`apps/web/src/options-drawer/bindings-editor.test.ts` & `apps/web/src/controls-guide/controls-guide.test.ts`:**
   - Verified storage hardening, foreign-key preservation, live `InputHandle` hydration, keyboard/mouse/gamepad capture, `Esc` dialog guard, conflict swaps, Reset All cleanup, and Controls Guide binding updates.

## Verification

- `pnpm exec biome check --write` on all 6 touched files -> PASS
- `pnpm --filter @arcward/web run typecheck` -> PASS
- Focused Node `--repeats 5` (`bindings-editor.test.ts`, `controls-guide.test.ts`, `wire.test.ts`, `bundle-diet.test.ts`) -> PASS (`4/4` files, `34/34` tests × 5 repeats in `18.40 s`)
- `pnpm check --browser=none` (`0` cached, `4/4` tasks, `19/19` repo checks incl. `ui-hygiene` `ButtonFace`/`ButtonText` forced-colors check, `@arcward/web:lint` `1,178` files, `typecheck`, `build` `2,543` modules, `@arcward/web:test:node` `320/320` files / `1,866/1,866` tests in `18.51 s`) -> PASS in `42 s` (also re-verified on clean commit).
- Full uncached `[chromium-slot]` `pnpm check --strict` after merging latest green `origin/main` (`714631d45`) on `9ef574c83` -> **`pnpm check passed on 9ef574c83 in 63 s`** (`0` cached across all tasks; `19/19` repo checks `3.4 s`; `@arcward/web:lint` `1,230` files; `typecheck`; `build` `2,603` modules; `@arcward/web:test:node` **`329/329` / `1,949/1,949`** `10.47 s`; `@arcward/web:test:browser` **`113/113` / `364/364`** in `29.68 s` + `vitest.copy.config.ts` **`22 passed | 1 skipped (23)` / `72 passed | 2 skipped (74)`** in `14.01 s`; earlier `35a2f9a14` uncached Chromium run also passed in `82 s`).
