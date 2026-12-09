# 2026-12-09 — Fix `#2808` (`flag-hub` v2 Escape/dialog/forced-colors/WCAG & `sun-pillars` zero-alloc/Rule-9/order)

**Agent / model:** Antigravity swarm worker `light` (Gemini Pro Next)
**Branch:** `antigravity/fix-2808-flag-hub-v2-and-sun-pillars`
**Closes:** `#2808` (post-merge follow-up for `#2746` and `#2756`)

## What was fixed

### 1. `apps/web/src/flag-hub/` (`#2746`)
- **`boot.ts`:**
  - Added live `isFlagHubDialogOpen(doc, open)` checking `(dlg as HTMLDialogElement).open || dlg.hasAttribute('open')` and synced `open = false` automatically on the `<dialog>` `'close'` event (`syncDialogCloseListener()` + cleanup in `stop()`), preventing desynced `open` state from swallowing `Escape` globally after closing with the mouse or `dialog.close()`.
  - Hardened both `shouldIgnoreFlagHubHotkey` and capture-phase `Escape` using shared `../keyboard-guards.ts` (`hasOpenModalDialog`, `isCleanViewActive`, `isEditableKeyTarget`, `0` edits to `keyboard-guards.ts`): rejects `defaultPrevented`, `repeat`, IME (`isComposing || keyCode === 229`), modifiers (`alt`/`ctrl`/`meta`/`shift`), higher open `dialog[open]` or `[aria-modal="true"]:not([hidden])` modals, Clean View (`html.aw-clean` / `.aw-ui.aw-clean`), and non-search editable targets via `composedPath()`/`activeElement` inside `try/catch`.
- **`search.ts`:**
  - Hardened `onInputKeyDown` `Escape` clearing with `defaultPrevented`, `repeat`, IME (`isComposing || keyCode === 229`), and modifier guards.
  - Added `@media (forced-colors: active)` CSS rules using CSS system colors (`Canvas`, `CanvasText`, `Field`, `FieldText`, `GrayText`, `ButtonFace`, `ButtonText`, `Highlight`, `0` hex/rgba literals inside block).
- **`flag-hub-v2.browser.test.ts`:**
  - Fixed WCAG 2.2 blue luminance coefficient typo (`0.722` -> `0.0722`).
  - Added Chromium regressions for mouse/`dialog.close()` sync + non-swallowed `Escape`, IME (`isComposing` & `keyCode === 229`), `repeat`, modifiers, higher `[aria-modal="true"]`, Clean View, and `@media (forced-colors: active)`.

### 2. `packages/render/src/sun-pillars/` (`#2756`)
- **`types.ts` & `pass.test.ts`:** Updated `SUN_PILLARS_PASS_ORDER` from `347` (`PASS_ORDER.clouds + 37`) to `349` (`PASS_ORDER.clouds + 39`), eliminating pass-order collision with `craft-sonic-cone` (`347`).
- **`model.ts`:** Added pre-allocated mutable `result: MutableSunPillarsPackResult` inside `SunPillarsScratch` (`writeResult`) so `packSunPillarsInto(...)` allocates `0` objects per frame on both active and fast-skipped frames.
- **`pass.ts`:** Removed all raw `performance.now()` calls and `lastEncodeCpuMs` from `encode()`, added `!ctx.frameUniforms` guard, and nested `try { rp?.end(); } finally { this.#colorAttachment.view = ...; }`.
- **`pass.browser.test.ts`:** Replaced raw `lastEncodeCpuMs` timing check with `@arcward/perfkit` `measureBudget` (`normalisedMs`, Rule-9 `10x` cap `< 2.5 ms/frame` on hardware / `< 25.0 ms/frame` on SwiftShader, `0` `isSoftwareWebGpuAdapter` skips, `0` raw `performance.now()`).

## Verification

- `pnpm exec biome check apps/web/src/flag-hub/ packages/render/src/sun-pillars/`
- `pnpm --filter @arcward/web exec tsc --noEmit` & `pnpm --filter @arcward/render exec tsc --noEmit`
- `pnpm --filter @arcward/web exec vitest run --project node src/flag-hub/` (`3/3` files, `16/16` PASS)
- `pnpm --filter @arcward/render exec vitest run --project node src/sun-pillars/` (`5/5` PASS, `packSunPillarsInto normalised=1165.8 ns/frame`)
- Chromium tests (`flag-hub-v2.browser.test.ts` & `sun-pillars/pass.browser.test.ts`) under `[gpu-lock]`
- `node tools/check/src/cli.ts` & `pnpm --filter @arcward/web run build`
