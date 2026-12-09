# Log: Fix public rollback authorization, agent-explorer Clean View / hotkey / Escape guards, and World Lab dialog hotkey / Escape / CSS (#2584, #2541)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`@render-trees`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/fix-2584-2541-rollback-auth-explorer-worldlab`
- **Closes:** `#2584`, `#2541`

## What Changed

### 1. Disable unauthenticated public ring edit rollback (`apps/collector`, `#2584`)
- `apps/collector/src/routes/shared-edits.ts`:
  - Removed `handlePublicRingRollbackPost` and `defaultRollbackLimiter`.
  - Updated `handleSharedEdits` so `POST /_/w/:ringKey/edits/rollback` unconditionally returns `403` (`code: 'forbidden'`, `error: 'public rollback disabled; use Cloudflare Access /admin/api/world/rollback-edits'`), while `GET` still returns `405`.
  - Rollback remains exclusively gated behind Cloudflare Access on `POST /admin/api/world/rollback-edits` (`handleAdminSharedEditsRollback`).
- `apps/collector/src/routes/shared-edits.test.ts` & `apps/collector/src/routes/shared-edits.worker.test.ts`:
  - Updated unit and live workerd+D1 integration tests to assert anonymous `POST /_/w/:ringKey/edits/rollback` fails closed with `403` `forbidden` and leaves chunk snapshots and ops intact, while Cloudflare-Access-authenticated admin rollback succeeds (`200`).

### 2. Harden Clean View & keyboard/Escape guards in `agent-explorer` (`apps/web/src/agent-explorer`, `#2584`)
- `apps/web/src/agent-explorer/boot.ts`:
  - Added `html.aw-clean .aw-ae-root` alongside `body:has(.aw-ui.aw-clean) .aw-ae-root` in `ensureStyles`.
  - Hardened `isCleanViewActive(doc)` to check `doc.documentElement?.classList?.contains?.('aw-clean')` in addition to `doc.querySelector('.aw-ui.aw-clean')` inside `try/catch`.
  - Added local `hasOpenModalOrAriaDialog(doc)` (`dialog[open]` + `[aria-modal="true"]:not([hidden])` in `try/catch`) and `isAnyEditableTarget(e, doc)` (`e.target`, `composedPath()[0]`, `doc.activeElement`, `isEditableKeyTarget`, plus ARIA `role="textbox" | "searchbox" | "combobox"` in `try/catch`).
  - Guarded both `shouldToggleAgentExplorerKey` and capture-phase `onKeyDown` (`Escape`) with `defaultPrevented`, `repeat`, `isComposing || keyCode === 229`, `isAnyEditableTarget`, `isCleanViewActive`, and `hasOpenModalOrAriaDialog`.
- `apps/web/src/agent-explorer/agent-explorer.test.ts`:
  - Added tests covering `html.aw-clean` CSS & JS blocking, `defaultPrevented`, `repeat`, `isComposing`, `keyCode: 229`, `composedPath()` / `doc.activeElement` / ARIA-role editable blocking, and `[aria-modal="true"]:not([hidden])` blocking capture-phase `Escape` without stealing focus.

### 3. Fix World Lab reduced-motion CSS, hotkey collision, Clean View, and `<select>` Escape (`packages/ui/src/panels/world-lab`, `#2541`)
- `packages/ui/src/panels/world-lab/panel.ts`:
  - Added `body:has(.aw-ui.aw-clean) .aw-panel.aw-p-world-lab` to the Clean View CSS rule alongside `html.aw-clean` and `.aw-ui.aw-clean`, and updated `isClean()` to check `el.closest`, `doc.documentElement.classList.contains('aw-clean')`, and `doc.querySelector('.aw-ui.aw-clean')` inside `try/catch`.
  - Removed the three `!important` declarations from `@media (prefers-reduced-motion: reduce)`.
  - Rebound the panel shortcut from colliding `Alt+Shift+W` (`KeyW`) to collision-free `Alt+Shift+0` (`Digit0`) in `aria-keyshortcuts`, `title`, and `onDocKeyDown`, with `e.keyCode === 229` guard and `try/catch` around `composedPath()`, `doc.activeElement`, `querySelector`, and `classList`.
  - Extracted idempotent `syncClosedState()` (preserving once-per-open focus restoration and always syncing `aria-expanded="false"`) and hooked `<dialog>` `'close'` event so native `dialog.close()` stays in sync.
  - Shared `shouldHandleEscape(e)` across both `onCaptureEscape` and `dlg`'s bubble-phase `keydown` handler so `defaultPrevented`, `repeat`, `isComposing`, `keyCode === 229`, and `isEditableEventTarget(e)` (including `<select class="aw-worldlab-select">`) are respected.
- `packages/ui/src/panels/world-lab/panel.test.ts` & `panel.browser.test.ts`:
  - Asserted zero `!important` in `WORLD_LAB_CSS` and presence of both `html.aw-clean` and `body:has(.aw-ui.aw-clean)` selectors.
  - Verified in headless Chromium that `Alt+Shift+W` no longer opens World Lab, `Alt+Shift+0` toggles it with Clean View / `[aria-modal="true"]:not([hidden])` / `keyCode: 229` guards, `Escape` inside `<select class="aw-worldlab-select">` keeps the dialog open, and native `dialog.close()` resets `aria-expanded` and restores focus via `'close'`.

## Verification
- `pnpm exec biome check --write apps/collector/src/routes/shared-edits* apps/web/src/agent-explorer/ packages/ui/src/panels/world-lab/`: 13 files checked, 0 errors.
- `CI=1 pnpm --filter @arcward/collector test`: 21 test files, 194 tests passed (including `shared-edits.worker.test.ts` in live workerd + D1).
- `CI=1 pnpm --filter @arcward/web exec vitest run --project node`: 179 test files, 858 tests passed.
- `CI=1 pnpm --filter @arcward/ui test`: 98 test files, 458 tests passed (Node + Chromium).
- `pnpm --filter @arcward/collector exec tsc --noEmit -p tsconfig.json && pnpm --filter @arcward/web exec tsc --noEmit -p tsconfig.json && pnpm --filter @arcward/ui exec tsc --noEmit -p tsconfig.json`: 0 errors.
- `node tools/check/src/cli.ts && pnpm --filter @arcward/web build`: repo checks passed; Vite build transformed 1432 modules cleanly.
