# 2026-12-14 — Cold-boot LoAF slicing & forced style elimination (`#6249`)

- **Role:** `[antigravity m4-mcp-key]`
- **Issue:** `#6249`
- **PR:** `#6250`
- **Branch:** `antigravity/perf-6249-cold-boot-main-loaf`

## Problem & Production Telemetry

Live 24h production LoAF telemetry identified `main-*.js` (`544–746 ms` `maxMs`, `2,178 ms` total) and `boot-*.js` (`308 ms` `maxMs`, `627 ms` total) alongside `57–64 ms` `maxForcedStyleDuration` as the #4 cold-boot offender group behind `#6239` (`PR #6240`) and `#6241` (`PR #6242`).

## Diagnosed Root Causes & Fixes

1. **`packages/ui/src/mount.ts` (`observeAreaHeight` forced style recalc, 57–64 ms):**
   - `observeAreaHeight('bottom-right', '--aw-br-h', 8)` and `observeAreaHeight('top-left', '--aw-tl-h', 14)` both read `Math.ceil(el.offsetHeight)` inside `ResizeObserver` callbacks and immediately called `host.style.setProperty(cssVar, ...)`. After `mountUi()` injects `UI_CSS` and mounts panels, the first callback dirties style on `.aw-ui`, causing the second callback's `el.offsetHeight` read to force a synchronous full-tree style recalc + layout.
   - Added `readResizeAreaHeight(entries, el)` in `packages/ui/src/mount.ts` to read `ResizeObserverEntry.borderBoxSize?.[0]?.blockSize` (with `contentRect.height` fallback) before touching `el.offsetHeight` (retained only as fallback for synthetic empty-entry mocks).
2. **`apps/web/src/main.ts` + `apps/web/src/app.ts` (`main-*.js` 544–746 ms LoAF & synchronous pool spawn):**
   - `main.ts` previously wrote `document.documentElement.dataset` via `publishBuildInfoToDocument(document)` synchronously before `bootPage()` -> `startSkeleton()` -> `startApp()` measured `opts.canvas.getBoundingClientRect()`, and synchronously executed `startSkeleton()`, `reportCpuPerformance()`, `injectSpeculationRules()`, and `registerServiceWorker()` inside top-level module evaluation.
   - Updated `main.ts` to yield top-level `bootPage()` via `yieldToMain()` and defer `publishBuildInfoToDocument`, `reportCpuPerformance`, `injectSpeculationRules`, and `registerServiceWorker` into a subsequent `yieldToMain()` housekeeping task (`scheduleBootHousekeeping()`).
   - Extracted `spawnWorldgenPool` / `spawnSecondaryWorldgenWorkers` (`apps/web/src/skeleton/worldgen-pool-spawn.ts`) and wired `apps/web/src/app.ts` so `worldgen` worker `0` still spawns synchronously (preserving immediate frame-0 terrain work and synchronous invariants), while secondary workers (`1..genCount-1`) spawn in yielded batches of `2` joined into `app.started` with full early-stop `MessagePort` cleanup.
3. **`apps/web/src/skeleton/wire.ts` (`boot-*.js` 308 ms LoAF):**
   - Extracted `scheduleSecondaryBootAttachments` (`apps/web/src/skeleton/secondary-boot.ts`) and wrapped `wire.ts`'s `attachOption` + secondary attachments (`bare-launchers`, `tool-dock/boot`, `craft-models`, `persistence-ui`, `bindings-editor`, `fov-options`, `options-toggle`) through `enqueueFlagMount` (reusing existing `frame-yield.ts` untouched), separating the four options-dialog observers behind a second `yieldAnimationFrame()`.

## Files Changed

- `packages/ui/src/mount.ts`
- `packages/ui/src/mount-observe-area.test.ts`
- `apps/web/src/main.ts`
- `apps/web/src/app.ts`
- `apps/web/src/skeleton/wire.ts`
- `apps/web/src/skeleton/secondary-boot.ts`
- `apps/web/src/skeleton/worldgen-pool-spawn.ts`
- `apps/web/src/skeleton/cold-boot-loaf.test.ts`
- `apps/web/vite.config.ts`
- `docs/log/2026-12-14-perf-6249-cold-boot-main-loaf.md`

## Verification

- Targeted Node unit tests:
  - `packages/ui/src/mount-observe-area.test.ts`: `1/1` passed (`0` `el.offsetHeight` reads on `borderBoxSize` and `contentRect` paths).
  - `apps/web/src/skeleton/{cold-boot-loaf,bare-launchers,flags,initial-preload,bundle-diet}.test.ts`: `35/35` passed.
  - `apps/web/src/app.test.ts`: `15/15` passed; `apps/web/src/skeleton/wire.test.ts`: `21/21` passed.
- Pending Stage 1 strict check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`) and Stage 2 Chromium browser check.
