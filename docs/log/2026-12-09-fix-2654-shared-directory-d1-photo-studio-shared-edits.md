# Log — 2026-12-09 — Fix #2654 shared-directory D1 fail-closed & photo-studio / shared-edits Escape guards

- **Agent:** `[antigravity auto]` (`render-terrain`)
- **Branch:** `antigravity/fix-2654-shared-directory-d1-photo-studio-shared-edits`
- **Closes:** `#2654`

## Root Causes Fixed

1. **`apps/collector/src/routes/shared-directory.ts` (merged `#2607`):**
   - Scoped `safeAll` and `safeFirstCount` `catch` blocks strictly to missing-table D1 errors (`/no such table/i`, inspecting `err.message` and `err.cause`), rethrowing all real D1 failures (locks, timeouts, I/O outages).
   - Fixed `handleSharedDirectory`: when `!db`, returns `200` empty directory with `Cache-Control: no-store` (instead of `public, max-age=15`); when D1 throws a real outage error, fails closed with `503` + `Cache-Control: no-store` + `{ error: 'service_unavailable' }` across `GET` and `HEAD` (preventing CDN/browser caching of false empty `200` responses).
   - Fixed `handleAdminWorldSummary`: real D1 errors now propagate cleanly to `routes/admin.ts`'s `try/catch -> 500` handler with `Cache-Control: no-store` and `X-Robots-Tag: noindex`.
   - Added regression tests in `apps/collector/src/routes/shared-directory.test.ts`.

2. **`apps/web/src/photo-studio/boot.ts` (merged `#2602`):**
   - Hardened capture-phase `onKeyDown` `Escape` handling with `shouldHandlePhotoStudioEscape`: guards `defaultPrevented`, `repeat`, modifiers (`altKey`/`shiftKey`/`ctrlKey`/`metaKey`), IME composition (`isComposing || keyCode === 229`), editable targets (`target`, `composedPath()`, `doc.activeElement`, plus ARIA `textbox`/`searchbox`/`combobox`), open modals (`dialog[open]` and `[aria-modal="true"]:not([hidden])` in `try/catch`), and Clean View (`html.aw-clean` and `.aw-ui.aw-clean` in `try/catch`).
   - Guarded trigger focus restoration with `!isPhotoStudioCleanViewActive(doc)` so hidden triggers are never focused in Clean View.
   - Added regression tests in `apps/web/src/photo-studio/photo-studio.test.ts`.

3. **`apps/web/src/shared-edits/{boot.ts,types.ts}` (post-`#2605`):**
   - Extracted `try/catch`-guarded `isSharedEditsCleanViewActive`, `hasSharedEditsOpenModal`, `isSharedEditsEditableTarget`, and `shouldHandleSharedEditsEscape` in `types.ts`, and updated `shouldToggleSharedEditsHud` to check `html.aw-clean`, `.aw-ui.aw-clean`, `doc.activeElement`, and `[aria-modal="true"]:not([hidden])`.
   - Hardened capture-phase `onWindowKeyDown` (and `onRootKeyDown`) `Escape` handlers in `boot.ts` with `shouldHandleSharedEditsEscape`, and guarded `pillBtn.focus()` with `!isSharedEditsCleanViewActive(doc)`.
   - Added regression tests in new `apps/web/src/shared-edits/shared-edits-hud.test.ts` (leaving `shared-edits.test.ts` untouched to avoid colliding with `#2637`).

## Verification

- `pnpm exec biome check apps/collector/src/routes/shared-directory.ts apps/collector/src/routes/shared-directory.test.ts apps/web/src/photo-studio/boot.ts apps/web/src/photo-studio/photo-studio.test.ts apps/web/src/shared-edits/boot.ts apps/web/src/shared-edits/types.ts apps/web/src/shared-edits/shared-edits-hud.test.ts docs/log/2026-12-09-fix-2654-shared-directory-d1-photo-studio-shared-edits.md`
- `pnpm --filter @arcward/web exec tsc --noEmit`
- `pnpm --filter @arcward/collector exec tsc --noEmit` (`0` errors)
- `pnpm --filter @arcward/web exec vitest run --project node src/photo-studio/photo-studio.test.ts src/shared-edits/shared-edits-hud.test.ts src/shared-edits/shared-edits.test.ts`
- `pnpm --filter @arcward/collector exec vitest run src/routes/shared-directory.test.ts`
- `pnpm --filter @arcward/tool-check test`
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web build`
