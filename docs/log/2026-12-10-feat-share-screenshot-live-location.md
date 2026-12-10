# Bare-`/` 1-Click Screenshot + Web Share & Share Live Location (`/w/` Join Link)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`contracts`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-share-screenshot-live-location`
- **Scope:** `packages/ui/src/{types.ts,core/public.ts,panels/share/panel.ts,panels/share/panel.test.ts,panels/share/panel.browser.test.ts}`, `apps/web/src/share/{api.ts,actions.ts,actions.test.ts}`, `apps/web/src/flags/ui-onboarding-and-privacy.ts`, and this log file only (`0` edits to `packages/core`, `apps/collector/`, `apps/web/src/skeleton/`, `tool-dock/`, or `pnpm-lock.yaml`).

## What Changed

1. **Compact Bare-`/` Share Bar (`packages/ui/src/panels/share/panel.ts`, `packages/ui/src/types.ts`, `packages/ui/src/core/public.ts`):**
   - Preserved `Share` as the first `<button>` and fallback link input as the first `<input>` inside `.aw-p-share` (100% compatible with existing tests & shortcuts).
   - Added crisp `Photo` (`.aw-share-photo`, camera icon) and `Live` (`.aw-share-live`, live-signal icon) buttons directly inside `.aw-p-share .aw-share-bar` (hiding compact text labels under `560px` mobile width while keeping `aria-label` & `title` for `0 px` HUD overlap at `1440×900` and mobile).
   - Added `aria-busy` / `disabled` double-click guards, clean `AbortError` handling, `aria-pressed="true"` live state indicator, complete `@media (forced-colors: active)` styling (`Highlight`/`HighlightText`, `GrayText` + `opacity: 1` on `:disabled`), zero `!important`, and 4-selector Clean View.
   - Added standalone built-in fallbacks (`<canvas>.toBlob` + `navigator.share` + download; `liveShareUrl` `/w/` + `navigator.share` + clipboard + fallback link input) when mounted outside `apps/web`.
2. **Cold-Boot-Diet-Safe Lazy Actions (`apps/web/src/share/api.ts`, `apps/web/src/share/actions.ts`, `apps/web/src/flags/ui-onboarding-and-privacy.ts`):**
   - `apps/web/src/share/api.ts` contains zero static value imports of heavy workspace packages (`bundle-diet.test.ts` stays 100% green); `apps/web/src/share/actions.ts` loads strictly on click via dynamic `import('./actions.ts')`.
   - `captureAndShareScreenshot`: captures PNG from live WebGPU render worker via `createWorkerFrameCapture` + `composePostcardBlob` (with `<canvas>.toBlob` fallback), invokes `navigator.share({ files: [pngFile], title, text, url })` when `navigator.canShare?.({ files })` holds, and cleanly falls back to `navigator.share({ title, text, url })` + PNG download + clipboard copy.
   - `activateAndShareLiveLocation`: builds canonical `/w/<ring>/<sector>/<x>,<y>?t=...&look=...&flags=...,live-presence,shared-edits` at exact current position, updates browser URL in place via `history.replaceState` (zero reload), lazily activates `/w/` shared-world sync (`attachSharedWorldSync`) + live presence (`attachLivePresence` + `setVisibility('public')`), and invokes `navigator.share` + clipboard copy + fallback input.
3. **Tests:**
   - Added unit tests in `apps/web/src/share/actions.test.ts` and `packages/ui/src/panels/share/panel.test.ts` plus real Chromium `1440×900` + mobile `390×844` DOM/overlap/action tests in `packages/ui/src/panels/share/panel.browser.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm exec biome check` (`11` files): **0 issues**
- `pnpm exec tsc --noEmit` (`packages/ui/tsconfig.json`, `apps/web/tsconfig.json`, `apps/web/tsconfig.node.json`): **0 errors**
- `@arcward/ui` Node Vitest (`src/panels/share/{panel,bookmarks}.test.ts`): **2/2 files, 7/7 PASS (`795 ms`)**
- `@arcward/ui` real Chromium (`--project chromium-isolated src/panels/share/panel.browser.test.ts src/mount.browser.test.ts`): **2/2 files, 30/30 PASS (`8.36 s`; `1440×900` `0 px` overlap + `390×844` compact mobile icons + full keyboard reachability)**
- `@arcward/web` Node Vitest (`src/share/actions.test.ts`, `src/skeleton/bundle-diet.test.ts`): **2/2 files, 6/6 PASS (`1.56 s`)**
- `pnpm --filter @arcward/web build`: **PASS (`2,109` modules, `1.66 s`)**
