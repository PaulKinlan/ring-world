# Session Log: Fix `#1054` — `atlas`, `share`, `atlas-store`, and `craft` Audit Fixes

- **Date:** 2026-12-08
- **Tool / Model:** `[antigravity gemini-4-neon]` (swarm worker `markings-ui`)
- **Branch:** `antigravity/fix-1054-atlas-share-craft-audit`
- **Issue:** `Closes #1054` (`found,bug,size-M`)

## What Was Fixed (TDD: failing tests before fix, green after)

1. **`packages/ui/src/panels/atlas/virtual.ts` (`sortNewestFirst`):**
   - Tightened the zero-copy fast path from `nonIncreasing` (`cur <= prev`) to `strictlyDecreasing` (`cur < prev`) so equal-timestamp runs (e.g., `[A(1000), B(1000)]` or `[A(2000), B(1000), C(1000)]`) correctly break ties by reverse input order (`[B, A]`, `[A, C, B]`) as documented.
2. **`packages/ui/src/panels/atlas/panel.ts`:**
   - Guarded `onDocKeyDown` against `e.defaultPrevented`, Clean View (`.aw-ui.aw-clean` and `html.aw-clean`) on `Tab`, and `isEditableTarget(doc.activeElement)`.
   - Guarded `onElKeyDown` against `destroyed` and `e.defaultPrevented`.
   - Guarded `padWatch` (`watchGamepadButton`) against `dialog[open]` and Clean View (`.aw-clean`).
   - Added `if (destroyed) return;` guards on filter, row click/keydown, waypoint remove, viewport scroll, and toggle/close handlers.
3. **`packages/ui/src/panels/share/{bookmarks,panel}.ts`:**
   - `bookmarks.ts`: rejected malformed stored `/r/...` paths containing whitespace, control chars, or parentheses in `isBookmark`, and sanitized Markdown export labels (newlines/tabs/brackets) and URLs (`(` -> `%28`, `)` -> `%29`, whitespace) in `formatBookmarksMarkdown`.
   - `panel.ts`: guarded `onKeyDown` (`KeyB`) against `e.defaultPrevented`, `isEditableTarget(doc.activeElement)`, and `html.aw-clean`; added `if (destroyed) return;` guards on `bmToggle`, `saveBtn`, `noteInput`, `drawer`, `jumpBtn`, and `delBtn`.
4. **`apps/web/src/atlas-store/store.ts` (`load`):**
   - Re-checked `pending.get(ringKey)` after `ensureOpen()`, IndexedDB `get()`, and `validateAtlasRecord()` awaits so a concurrent `save(newer)` during an in-flight `load()` never returns stale disk data.
5. **`apps/web/src/craft/{bridge,controller}.ts`:**
   - `bridge.ts`: snapshotted listener sets (`[...set]`) and isolated listener/replay exceptions in `publishCraftTelemetry` and `subscribeCraftTelemetry`; exported `resetCraftRenderState(app)`.
   - `controller.ts`: subscribed to `app.onRingChange` to keep `lastSimMode` synced across ring hot-swaps, and called `resetCraftRenderState(app)` on `stop()` when a mounted craft was active.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/ui` `typecheck`, `lint`, Node (`atlas/virtual.test.ts`, `share/bookmarks.test.ts`), and Chromium (`atlas/panel.browser.test.ts`, `share/panel.browser.test.ts`): PASS
- `@arcward/web` `typecheck` (browser + node), `lint`, `vite build`, Node (`craft/craft.test.ts`), and Chromium (`atlas-store/store.browser.test.ts`): PASS
