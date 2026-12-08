# 2026-12-08 — Personal Ring Atlas: Saved Vista Bookmarks & Explorer Compass Tape (`#301`)

- **Agent:** `antigravity gemini-pro-next` (`@render-trees`)
- **Issue:** `#301` (`UX & Gameplay: Personal Ring Atlas (Saved Vista Bookmarks & Explorer Compass Tape)`)
- **Branch:** `antigravity/feat-301-bookmarks-compass`

## What changed

Strictly additive changes inside `packages/ui/src/panels/share/` and auto-discovered `packages/ui/src/panels/compass/` (zero edits to `packages/core`, `packages/ui/src/{mount,style,types,format}.ts`, or any other panel; zero hardcoded ring-class names):

1. **[`packages/ui/src/panels/share/bookmarks.ts`](../../packages/ui/src/panels/share/bookmarks.ts)** & **[`bookmarks.test.ts`](../../packages/ui/src/panels/share/bookmarks.test.ts)**:
   - Pure `localStorage` persistence (`arcward.vista-bookmarks.v1`, cap `MAX_BOOKMARKS = 24`, defensive JSON/quota guards), canonical `/r/...` address generation via `formatAddress`, path-based deduplication (`upsertBookmark`), removal (`removeBookmark`), and paste-ready Markdown (`formatBookmarksMarkdown`) & JSON (`formatBookmarksJson`) multi-ring comparison exports.
2. **[`packages/ui/src/panels/share/panel.ts`](../../packages/ui/src/panels/share/panel.ts)** & **[`panel.browser.test.ts`](../../packages/ui/src/panels/share/panel.browser.test.ts)**:
   - Keeps `Share` as the first `<button>`, the clipboard-fallback link box as the first `<input>`, and zero collapsed padding (`paddingTop: 0px`) matching all existing tests.
   - Adds a compact inline `Saved` / `Saved (N)` toggle pill (`aria-expanded`) and global `B` shortcut (ignoring editable controls and modifiers, cleaned up in `destroy()`) to bookmark the current vista across rings.
   - Collapsible Saved Vistas drawer with optional custom label input, one-click jump via `api.navigate`, `MD` / `JSON` clipboard export, and per-item remove button (`×`).
3. **[`packages/ui/src/panels/compass/format.ts`](../../packages/ui/src/panels/compass/format.ts)**, **[`format.test.ts`](../../packages/ui/src/panels/compass/format.test.ts)**, **[`panel.ts`](../../packages/ui/src/panels/compass/panel.ts)**, & **[`panel.browser.test.ts`](../../packages/ui/src/panels/compass/panel.browser.test.ts)**:
   - Auto-discovered (`id: 'compass'`) minimal 1-line translucent top-center azimuth ruler (`SPIN 0° · +RIM 90° · ANTI 180° · -RIM 270°`) updated smoothly in the existing 4 Hz `ui.update` loop strictly via CSS `translate3d(...)` and `setText` with zero DOM layout reads.
   - Uses `position: fixed` at top center (`pointer-events: none`, `aria-hidden="true"`), adding zero height to corner columns, hiding automatically under `H` clean view (`.aw-ui.aw-clean`), and suppressing cleanly on phone/narrow viewports (`.aw-ui.aw-phone`, `@media (max-width: 720px)`) to preserve thumb zones and `390×844` layout fit.

## Checks & measurements

- `pnpm exec biome check packages/ui/src/panels/share/ packages/ui/src/panels/compass/ packages/ui/src/mount.browser.test.ts` — pass (`0` errors / warnings)
- `pnpm --filter @arcward/ui exec tsc --noEmit -p tsconfig.json` — pass
- `node tools/check/src/cli.ts` — pass (layers, imports, determinism, task files, wgsl)
- `pnpm --filter @arcward/ui exec vitest run --project node` — **10/10 files, 45/45 tests pass (`196 ms`)** (`bookmarks.test.ts` `3/3`, `4 ms`; `compass/format.test.ts` `3/3`, `2 ms`)
- `pnpm --filter @arcward/web build` — **pass (`256 ms`)**
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/share/panel.browser.test.ts src/panels/compass/panel.browser.test.ts src/a11y.browser.test.ts src/mobile-layout.browser.test.ts src/mount.browser.test.ts` — **5/5 files, 41/41 tests pass (`4.68 s`)**:
  - `src/panels/compass/panel.browser.test.ts` — `1/1` (`26 ms`)
  - `src/panels/share/panel.browser.test.ts` — `3/3` (`50 ms`)
  - `src/a11y.browser.test.ts` — `3/3` (`172 ms`)
  - `src/mobile-layout.browser.test.ts` — `18/18` (`478 ms`, `0.008 ms/update`)
  - `src/mount.browser.test.ts` — `16/16` (`2.81 s`): **`ui panel share: 0.0001 ms/frame`**, **`ui panel compass: 0.0001 ms/frame`** (budget `0.2 ms/frame`), `ui: 0.099 ms/pass`, cold mount `0.935 ms`
