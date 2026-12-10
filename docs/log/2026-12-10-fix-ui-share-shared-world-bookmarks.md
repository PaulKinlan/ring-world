# 2026-12-10 — `@arcward/ui` Share Panel Shared-World `/w/` Bookmark Persistence, Surrogate/Storage/Origin & Clean-View Shortcut Guards

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/fix-ui-share-shared-world-bookmarks`
- **Scope:** `packages/ui/src/panels/share/{bookmarks.ts,panel.ts,bookmarks.test.ts,panel.test.ts}`

## What changed

1. **Shared-world `/w/` bookmark persistence & storage hardening (`packages/ui/src/panels/share/bookmarks.ts`):**
   - Fixed `isSafeBookmarkPath` to accept canonical `/w/` shared-world paths alongside `/r/` paths (previously every bookmark saved on a shared world `/w/<ring>/...` was silently discarded by `loadBookmarks()` on reload!).
   - Added `MAX_BOOKMARKS_STORAGE_BYTES` (`64 KB`) size cap in `loadBookmarks` before `JSON.parse`; hardened `isBookmark` with `!Array.isArray`, `Object.hasOwn`, and optional `sector` (`string`) / `t` (finite `number`) validation.
   - Added surrogate-safe `sliceSafe(trimmed, 64)` in `createBookmark` so emoji/astral vista labels never leave a lone UTF-16 high surrogate.
   - Hardened `safeBookmarkUrl` to require `http:` or `https:` schemes (falling back to relative `path` on `javascript:` or malformed origins), added empty-label fallback (`cleaned || b.ring || b.path`) in `formatBookmarksMarkdown`, and guarded non-array inputs across `saveBookmarks`, `upsertBookmark`, `removeBookmark`, `formatBookmarksMarkdown`, and `formatBookmarksJson`.
2. **Clean-View/modal shortcut parity & safe `shareUrl`/`liveShareUrl` fallback (`packages/ui/src/panels/share/panel.ts`):**
   - Updated `KeyB` bookmark shortcut guard in `onKeyDown` to also block when `body.aw-clean` or `[aria-modal="true"]:not([hidden])` is active (matching `SHARE_CSS`).
   - Added `resolveShareHref` in `shareUrl` and `liveShareUrl` so invalid or non-`http(s)` origins cleanly return the canonical relative address instead of throwing `TypeError`.

## Verification & measurements

- `./node_modules/.bin/biome check packages/ui/src/panels/share/` — `5` files, `0` errors
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit` — `0` errors
- `node tools/check/src/cli.ts` — `17/17` repo checks PASS
- `./node_modules/.bin/vitest run --root packages/ui --project node` — `56/56` files, `244/244 PASS` (`846 ms`)
