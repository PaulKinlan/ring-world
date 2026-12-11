# 2026-12-11 — Photo Mode capture/save hooks & Vista Hunts integration (#5019)

- **Tool / Model:** Antigravity (`render-terrain`, `[antigravity auto]`)
- **Branch:** `antigravity/feat-5019-photo-mode-hooks`
- **Issue:** Closes #5019

## What changed

1. **`apps/web/src/photo-mode/postcard.ts`**
   - Exported `PHOTO_BEFORE_COMPOSE_EVENT` (`'arcward:photo-before-compose'`), `PHOTO_SAVED_EVENT` (`'arcward:photo-saved'`), `PhotoPostcardDecorator`, `PhotoBeforeComposeDetail`, and `PhotoSavedDetail`.
   - Extended `ExportPhotoPostcardDeps` and `exportPhotoPostcard` with optional `decorators?: readonly PhotoPostcardDecorator[]` and `filename?: string` (plus optional `compose` test seam).
   - When `decorators` is non-empty, `exportPhotoPostcard` draws the captured frame onto a temporary 2D `<canvas>` at final postcard resolution (`computePostcardSize(frame.width, frame.height, scale)`), invokes each decorator in order wrapped in `ctx.save()`/`ctx.restore()` with per-decorator `try/catch` error isolation before `composePostcardBlob` stamps the bottom address caption band, and eagerly zeroes the temporary canvas backing store in `finally`. Zero extra canvas allocation when `decorators` is empty.
   - Added `sanitizePostcardFilename` (strips control characters and path separators, ensures `.png` extension, falls back cleanly on blank inputs).
   - Guarded `triggerBlobDownload` on `typeof doc.createElement === 'function'` for safe constrained-DOM / Node execution.

2. **`apps/web/src/photo-mode/boot.ts`**
   - Re-exported `PHOTO_BEFORE_COMPOSE_EVENT`, `PHOTO_SAVED_EVENT`, `PhotoPostcardDecorator`, `PhotoBeforeComposeDetail`, and `PhotoSavedDetail`.
   - In `exportPostcardNow()`:
     - Dispatches cancellable `PHOTO_BEFORE_COMPOSE_EVENT` on `doc` before frame capture with `{ spec, pos, look, timeS, dayFraction, decorators: [] }`. If `ev.defaultPrevented` is true, aborts cleanly before capturing a GPU frame, updates status (`'Postcard export cancelled.'`), and skips `PHOTO_SAVED_EVENT`.
     - Forwards `beforeDetail.decorators` and `beforeDetail.filename` into `exportPhotoPostcard(...)`.
     - After `exportPhotoPostcard(...)` resolves, dispatches `PHOTO_SAVED_EVENT` on `doc` with `{ filename, spec, pos, look, timeS, dayFraction, caption, bytes, copiedUrl }`.
   - Added optional `capture` and `composePostcard` options on `AttachPhotoModeOptions` for deterministic unit/browser tests without mutating ownership of externally passed capture handles.

3. **`apps/web/src/vista-hunts/boot.ts`**
   - Added `preparePhoto(view)` and `commitPhoto()` on `VistaHuntsController` so external photos (from Photo Mode) are judged against the selected hunt and `VistaClockGuard` without mutating the solved book until `PHOTO_SAVED_EVENT` confirms the postcard saved (preventing cancelled or failed exports from falsely solving a hunt, while preserving live preview/wrong-place/wrong-time hints and one-solve-per-hunt guarantees).
   - Wired `attachVistaHunts` to listen to `PHOTO_BEFORE_COMPOSE_EVENT` (pushes `drawVistaStamp` into `detail.decorators` and sets `detail.filename` to `vistaPostcardFilename(...)` when solved) and `PHOTO_SAVED_EVENT` (commits the staged solve, persists the book, writes the pinned `vista` journal entry, emits `vista-hunts.solved`, and syncs the card), removing both listeners on `stop()`.
   - Deduplicated `attachVistaHunts`'s own `savePostcard` helper (kept for standalone `?flags=vista-hunts` usage without Photo Mode) by delegating directly to `exportPhotoPostcard` with `decorators` and `filename`.

4. **Tests**
   - `apps/web/src/photo-mode/photo-mode.test.ts`: verified decorator ordering, `save`/`restore` wrapping, throwing decorator isolation, backing-store cleanup, filename sanitization, 0-decorator fast path, cancellable `arcward:photo-before-compose` pre-capture abort, `arcward:photo-saved` payload, and error suppression.
   - `apps/web/src/vista-hunts/boot.test.ts`: verified `preparePhoto`/`commitPhoto` staging, preview rejection, uncommitted-solve clearing, and full `attachPhotoMode` + `attachVistaHunts` hook integration (stamping, filename override, journal dispatch, storage persistence, cancellation safety, and no double-stamp/double-solve on subsequent photos).
   - `apps/web/src/photo-mode/photo-mode.browser.test.ts`: added real-Chromium pixel verification that `PHOTO_BEFORE_COMPOSE_EVENT` decorators (`drawVistaStamp`) paint onto the top-right of the encoded PNG before the bottom address caption band and fire `PHOTO_SAVED_EVENT`.

## Verification

- `pnpm exec biome check apps/web/src/photo-mode/ apps/web/src/vista-hunts/` — `15` files, `0` errors / `0` warnings.
- `pnpm --filter @arcward/web run typecheck` — PASS (`tsconfig.json` + `tsconfig.node.json`).
- Targeted Node tests (`--repeats 4`, `3` files: `photo-mode.test.ts` `10/10`, `vista-hunts/boot.test.ts` `6/6`, `skeleton/bundle-diet.test.ts` `5/5`) — **`21/21` PASS** in `3.21 s`.
- Targeted Chromium browser tests (`--repeats 3`, `photo-mode.browser.test.ts` + `vista-hunts/ui.browser.test.ts`, verifying real Canvas 2D PNG pixel output of `drawVistaStamp` before caption band) — **`2/2` files / `5/5` tests × `4` PASS in `3.12 s`**.
- **Full uncached Chromium `pnpm check` (merged with green `origin/main` `05cfa965c`):**
  - **`pnpm check passed on eab3a4218 in 101 s`** (`0` cached across all tasks: `19/19` repo checks, `@arcward/web:lint` `1,232` files, `@arcward/web:typecheck`, `@arcward/web:build` `2,649` modules, `@arcward/web:test:node` **`330/330` files / `1,964/1,964` tests**, `@arcward/web:test:browser` `chromium-isolated` **`113/113` files / `365/365` tests** + `vitest.copy.config.ts` **`22 passed | 1 skipped (23)` / `72 passed | 2 skipped (74)`**).
