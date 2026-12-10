# Session log: 2026-12-10 — Harden `time`, `compass`, and `share` UI panels

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/fix-ui-time-compass-share-bundle-guards`
- **Scope:** `packages/ui/src/panels/{time,compass,share}/**` (`10` code/test files + this log)

## What changed

1. **`packages/ui/src/panels/time/panel.ts` & `panel.test.ts`:**
   - Fixed IEEE-754 rounding drift in `wrapDayFraction(f)` for inputs already in `[0, 1)` (previously `((0.35 % 1) + 1) % 1 === 0.3500000000000001`) while preserving `-0 -> 0` normalization.
   - Hardened `filterValidSpectacles` to skip sparse array holes, array items, prototype-inherited `kind`/`label`/`dayFraction`/`leadS`, and non-finite `dayFraction`; added zero-regex C0/DEL/C1 control-char stripping with bounded lengths (`MAX_TIME_SPECTACLE_KIND_LEN = 32`, `MAX_TIME_SPECTACLE_LABEL_LEN = 64`).
   - Added 5th Clean View CSS selector (`.aw-clean .aw-panel.aw-p-time`, zero `!important`).
   - Isolated `api.setTimeOfDay`, `api.setTimeScale`, `set`, `invalidate`, and `win.{add,remove}EventListener` in `try/catch` so throwing host callbacks never break state updates or leave slider drag-lock stuck.
2. **`packages/ui/src/panels/compass/{format,panel}.ts` & `{format,panel}.test.ts`:**
   - Normalized `-0 -> 0` in `compassTapeOffsetPx` and panel `translate3d(...)` formatting.
   - Added 5th Clean View CSS selector (`.aw-clean .aw-panel.aw-p-compass`, zero `!important`).
   - Used `own()` (`Object.hasOwn` + `!Array.isArray`) on `state.address` -> `look` and `Object.hasOwn(rawLook, 0)` so prototype-inherited `look` or array `address` payloads degrade cleanly to `000° Spinward`.
3. **`packages/ui/src/panels/share/{bookmarks,panel}.ts` & `{bookmarks,panel}.test.ts`:**
   - Added `MAX_BOOKMARK_PATH_LEN = 2048`, `MAX_BOOKMARK_LABEL_LEN = 64`, `MAX_BOOKMARK_ID_LEN = 96`, `MAX_BOOKMARK_META_LEN = 128`, and zero-regex C0/DEL/C1 control-char validation/stripping across `isSafeBookmarkPath`, `isBookmark`, `createBookmark`, `safeBookmarkUrl`, `escapeMarkdownHref`, and `formatBookmarksMarkdown`.
   - Fixed `TypeError` crashes in `upsertBookmark`, `formatBookmarksMarkdown`, `formatBookmarksJson`, `createBookmark`, `shareUrl`, and `liveShareUrl` on nullish/array/malformed entries or addresses; filtered invalid entries and enforced `MAX_BOOKMARKS_STORAGE_BYTES` in `saveBookmarks`.
   - Added 5th Clean View CSS selector (`.aw-clean .aw-panel.aw-p-share`, zero `!important`), upgraded `onKeyDown` Clean View check to `el.closest('.aw-clean')`, added IME composition guards (`isComposing || keyCode === 229`) on `KeyB` and `noteInput`/`drawer`/`field` `Enter`/`Escape`, guarded `state.address?.flags` against non-array payloads, and isolated `api.navigate`, `toast`, `field.focus`/`select`, `doc.removeEventListener`, and `URL.revokeObjectURL` in `try/catch`.

## Verification

- `./node_modules/.bin/biome check packages/ui/src/panels/time/ packages/ui/src/panels/compass/ packages/ui/src/panels/share/`: **13 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/ui --project node`: **60/60 files, 274/274 PASS (`1.03 s`)**
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/panels/time/panel.browser.test.ts src/panels/compass/panel.browser.test.ts src/panels/share/panel.browser.test.ts`: **3/3 files, 15/15 PASS (`1.41 s`)**
