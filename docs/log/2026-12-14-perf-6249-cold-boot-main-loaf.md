# 2026-12-14 — Cold-boot LoAF slicing & forced style elimination (`#6249`)

- **Role:** `[antigravity m4-mcp-key]`
- **Issue:** `#6249`
- **Branch:** `antigravity/perf-6249-cold-boot-main-loaf`

## Problem & Production Telemetry

Live 24h production LoAF telemetry identified `main-*.js` (`544–746 ms` `maxMs`, `2,178 ms` total) and `boot-*.js` (`308 ms` `maxMs`, `627 ms` total) alongside `57–64 ms` `maxForcedStyleDuration` as the #4 cold-boot offender group behind `#6239` (`PR #6240`) and `#6241` (`PR #6242`).

## Root Causes

1. `packages/ui/src/mount.ts` (`observeAreaHeight`): both `bottom-right` (`--aw-br-h`) and `top-left` (`--aw-tl-h`) `ResizeObserver` callbacks read `Math.ceil(el.offsetHeight)` and immediately mutate `host.style.setProperty(cssVar, ...)`. After `mountUi()` injects `UI_CSS` and mounts panels, the first callback invalidates style on `.aw-ui`, causing the second callback's `el.offsetHeight` read to force a synchronous full-tree style recalculation + layout (`57–64 ms` `maxForcedStyleDuration`).
2. `apps/web/src/main.ts` and `apps/web/src/app.ts`:
   - `main.ts` writes `document.documentElement.dataset` via `publishBuildInfoToDocument(document)` before `bootPage()` -> `startSkeleton()` -> `startApp()` calls `canvas.getBoundingClientRect()`, and synchronously runs `reportCpuPerformance()`, `injectSpeculationRules()`, and `registerServiceWorker()` on the top-level evaluation frame.
   - `app.ts` calls `canvas.getBoundingClientRect()` twice during boot (`backing` computation and `sizeWatcher.emit()`), and synchronously spawns all `genCount` (up to `16`) `worldgen` Workers in a single tight loop inside `step('workers')`.
3. `apps/web/src/skeleton/wire.ts`: a single `yieldAnimationFrame().then(...)` callback fires 7 concurrent secondary attachments (`persistence-ui`, `bindings-editor`, `fov-options`, `options-toggle`, `bare-launchers`, `tool-dock/boot`, `craft-models`) without slicing through `enqueueFlagMount`, causing their `<style>` injections, dialog queries, and `MutationObserver` setups to pile onto one frame.

## Plan (Disjoint Ownership)

- `packages/ui/src/mount.ts` + `packages/ui/src/mount-observe-area.test.ts`: read `ResizeObserverEntry.borderBoxSize` / `contentRect` before falling back to `el.offsetHeight`.
- `apps/web/src/app.ts` + helper under `apps/web/src/`: reuse initial measured CSS dimensions in `sizeWatcher`'s initial boot emit and yield secondary `worldgen` worker creation (`1..genCount-1`) into micro-slices joined into `app.started`.
- `apps/web/src/main.ts`: defer non-critical DOM metadata and housekeeping (`publishBuildInfoToDocument`, `reportCpuPerformance`, `injectSpeculationRules`, `registerServiceWorker`) off the synchronous boot frame via `yieldToMain`.
- `apps/web/src/skeleton/wire.ts` + `apps/web/src/skeleton/cold-boot-loaf.test.ts`: slice secondary `yieldAnimationFrame` attachments via `enqueueFlagMount` and stagger options-dialog observers behind an extra frame yield.

## Verification

- Pending Stage 1 (`pnpm check --strict --browser=none`) and Stage 2 (`pnpm check --strict`).
