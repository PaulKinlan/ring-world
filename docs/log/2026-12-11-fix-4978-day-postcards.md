# 2026-12-11: Daily ring postcard announcement, thumbnail persistence, and calendar display (#4978)

Agent: Antigravity (`gemini-pro`)
Issue: [#4978](https://github.com/PaulKinlan/ring-world/issues/4978) (`Closes #4978`)

## What was done

1. **Capture announcement (`apps/web/src/postcard/overlay.ts`):**
   - Exported `POSTCARD_CAPTURED_EVENT` (`'arcward:postcard'`) and `PostcardCapturedEventDetail` (`{ blob, width, height, url }`).
   - Dispatched `new CustomEvent('arcward:postcard', { detail: { blob, width, height, url } })` on `window` immediately after a successful capture and toast without altering download, clipboard copy, or fallback link behavior.

2. **Bounded per-day IndexedDB thumbnail store (`apps/web/src/ring-of-the-day/postcards.ts` + `apps/web/src/save-registry/stores.ts`):**
   - Added `createDayPostcardsStore` backed by IndexedDB `'arcward-day-postcards'` (`version = 1`, store `'days'`, `keyPath = 'date'`), registered as `'progress'` store `'day-postcards'` in `SAVE_SPECS`.
   - Downscales captured postcard PNGs (`<= 240x150` preserving aspect ratio, WebP/JPEG/PNG bounded at `96 KiB` each and `256 KiB` per day) to plain `Uint8Array` records (`{ date, thumbnails: [{ mime, bytes, width, height, url, savedAtMs }] }`) so records serialize cleanly through `save-registry` and `.arcward` world files (`value-codec.ts`).
   - Enforces a per-day cap (`MAX_POSTCARDS_PER_DAY = 4`, keeping newest captures), serializes concurrent read-modify-put writes, validates/sanitizes all records on read and write (strict raster MIME allowlist + URL hygiene), and matches captures to the active daily ring date (`today` or marked `#day=<date>` across UTC midnight, ignoring captures from unrelated or mismatched rings).

3. **Calendar detail gallery (`apps/web/src/ring-of-the-day/boot.ts`, `calendar.ts`, `style.ts`):**
   - `boot.ts` listens for `'arcward:postcard'`, saves bounded thumbnails for the current daily ring date, passes `postcards: loadPostcards()` into `openCalendar`, pushes live updates to an open calendar, and cleans up listener + store on `stop()`.
   - `calendar.ts` & `style.ts` render saved day thumbnails via DOM APIs (`0` `innerHTML`, `0` extra `<a>` tags) inside `.aw-rotd-detail` with full `URL.revokeObjectURL` lifecycle cleanup, responsive mobile wrapping, and forced-colors border support.

## Checks

- Node tests + typecheck + `pnpm check --browser=none`: pending final check run before opening ready PR.
- Chromium browser tests (`apps/web/src/ring-of-the-day/postcards.browser.test.ts`): queued for `[chromium-slot]`.
