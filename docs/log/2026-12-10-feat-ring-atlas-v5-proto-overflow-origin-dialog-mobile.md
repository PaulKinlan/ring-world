# 2026-12-10 — Ring Atlas v5 Hardening (`apps/web/src/ring-atlas/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Branch:** `antigravity/feat-ring-atlas-v5-proto-overflow-origin-dialog-mobile`
- **Scope:** `apps/web/src/ring-atlas/{types.ts,boot.ts,ring-atlas.test.ts,ring-atlas.browser.test.ts}` + this log.

## Bugs Fixed & Hardening
1. **Bounded Option B strips (`types.ts`):** exported `MAX_ATLAS_OPTION_B_STRIPS = 24` (`12` pairs) and capped `resolveOptionBStripCount` so pathological `bands = 100_000` cannot OOM/freeze the SVG strip renderer.
2. **Strict `http:`/`https:` origin validation (`types.ts`, `boot.ts`):** exported `resolveRingAtlasOrigin` and wired it into `buildCurrentCoordShareUrl`, `buildBookmarkShareUrl`, and `boot.ts`'s `resolveOrigin()` so `javascript:`/`file:`/`data:` origins cleanly fall back to relative `/r/...` URLs.
3. **Storage DoS, prototype isolation & C1 control-char stripping (`types.ts`):** exported `MAX_RING_ATLAS_STORAGE_BYTES = 131_072` and `MAX_RING_ATLAS_SCAN_ITEMS = 512`; enforced pre-`JSON.parse` byte caps in `readStoredBookmarks` and `importBookmarksJson`, `Object.hasOwn` plain-object reads in `sanitizeBookmark` & bookmark containers, and full C0/DEL/C1 control-char stripping.
4. **Overflow-safe `ts0`/`s` wrapping (`types.ts`, `boot.ts`):** exported `wrapAtlasAbsS` (`TILE_BASE_M`, `-0 -> 0`) and wired it into `readPose()` and `saveCurrentBookmark()` so extreme `ts0 = 1e305` / `s = 1e308` never produce `Infinity`/`NaN` or drop bookmarks.
5. **Stale async `<dialog>` `'close'` guard, `storageArea` filter, foreign modal & `spinbutton` guards (`types.ts`, `boot.ts`):**
   - Guarded `onDialogClose` with `if (stopped || !dialogOpen || dialogEl?.open) return;` preventing queued Chromium `'close'` events from shutting a synchronously reopened Atlas dialog.
   - Filtered cross-tab `onStorage` by `ev.storageArea` when non-null.
   - Upgraded `shouldToggleRingAtlas` to scan `querySelectorAll` (detecting foreign modals after `ownDialog` in DOM order) and added `'spinbutton'` + `[contenteditable]` ancestor checks to `isEditableNode`.
   - Isolated `app.readLiveView`, `app.readCurrentView`, `opts.navigate`, `opts.onTeleport`, `app.onRingChange`, and `win.addEventListener` in `try/catch`.
6. **Mobile `390×844` `dvh` & touch targets (`boot.ts`):** upgraded to `100dvh`/`100dvw`, added `overflow-wrap: anywhere`, and raised `@media (max-width: 600px)` button/chip/trigger heights to `min-height: 36px` (zero `!important`).

## Verification
- `./node_modules/.bin/biome check apps/web/src/ring-atlas/`: **4 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/ring-atlas/ src/skeleton/bundle-diet.test.ts`): **2/2 files, 12/12 PASS (`851 ms`)**
- `@arcward/web` real Chromium (`--project chromium-isolated src/ring-atlas/ring-atlas.browser.test.ts`): **1/1 file, 1/1 PASS (`37 ms`)**
- `vite build` (`apps/web`): **PASS (`2,180` modules, `1.40 s`)**
