# Log: Track D Slice 2A — `apps/web/src/glass-hud/**` HTML-in-Canvas Frosted-Glass HUD Controller & Render Worker Bridge (`#5378`)

- **Date:** 2026-12-12
- **Refs:** `#5378`, `#5374`
- **Design:** [`docs/design/66-html-in-canvas-glass-hud.md`](../design/66-html-in-canvas-glass-hud.md), [`docs/decisions/2026-12-12-html-in-canvas-glass-hud-and-world-screens.md`](../decisions/2026-12-12-html-in-canvas-glass-hud-and-world-screens.md)
- **Branch:** `antigravity/feat-5378-glass-hud-web-bridge`

## Summary of Changes

Implemented Track D Slice 2A inside `apps/web/src/glass-hud/**` (leaving `README.md`, `apps/web/src/flags/*`, and `packages/render/src/index.ts` untouched for Slice 2B wiring):

1. **[`panel-tracker.ts`](../../apps/web/src/glass-hud/panel-tracker.ts)** (`560` LOC `<= 600`):
   - Tracks up to `GLASS_HUD_MAX_PANELS = 8` visible HUD elements matching `[data-panel], .aw-pill` via `ResizeObserver`, `MutationObserver`, `resize`, and `matchMedia` listeners, prioritizing primary `[data-panel]` / `[data-glass-priority]` surfaces ahead of `.aw-pill` launchers when > 8 are mounted.
   - Computes DPR-scaled pixel rects, normalized `[0, 1]` viewport bounds, clamped corner radii (`[0, 32]` px), opacity, `.aw-clean` / `.aw-hud-hidden` / `.aw-photo-mode` suppression, `prefers-reduced-motion` (`visorCurvature -> 0`), `prefers-contrast: more`, and `forced-colors: active` complete bypass (`0` panels).
   - Zero-alloc steady-state `sync()`: reuses pre-allocated `MutablePanelSlot` objects and cached panel slices (`changed: false`, stable `panels` reference) when DOM layout is unchanged.

2. **[`render-bridge.ts`](../../apps/web/src/glass-hud/render-bridge.ts)** (`455` LOC `<= 600`):
   - Auto-discovered lazily by `apps/web/src/workers/render-bridges-lazy.ts` on `__arcwardGlassHudPort` (`attachGlassHudRenderBridge`).
   - Validates port messages (`isGlassHudPortMessage`), retains/configures an optional transferred HTML-in-Canvas host `OffscreenCanvas`, queues `uploadPanel` frames received prior to `onPasses`, allocates/resizes per-panel `rgba8unorm` `GPUTexture`s, uploads frames via `@arcward/ui`'s `uploadWorldScreenFrame`, forwards accessibility preferences (`setActive`, `setReducedMotion`, `setHighContrast`), and posts `{ type: 'uploadFailed' }` back on upload rejection so the main thread falls back cleanly to plain DOM.

3. **[`surface-host.ts`](../../apps/web/src/glass-hud/surface-host.ts)** (`449` LOC `<= 600`) & **[`controller.ts`](../../apps/web/src/glass-hud/controller.ts)** (`581` LOC `<= 600`):
   - Reuses `@arcward/ui`'s `probeWorldScreenSupport` & `drawSourceToWebGpuTexture` across Chrome 155 (`content="drawable"` + `drawElementImageToTexture`), Chrome 150 (`layoutsubtree` + `copyElementImageToTexture`), and fallback routes.
   - Throttles `requestPaint()` strictly to dirty panels (`minPaintIntervalMs: 16`) with coalescing while a paint is queued and zero-alloc fast-path `tick()` when idle.
   - Suppresses duplicate CSS panel `background`, `backdrop-filter`, and `box-shadow` ONLY while WebGPU glass compositing is actively uploaded (`html[data-aw-glass-hud-active="true"] [data-aw-glass-hud-composited="true"]`, zero `!important` per `#5106`/`#6208`), and instantly reverts to full accessible DOM HUD whenever HTML-in-Canvas is unsupported, `.aw-clean` / `forced-colors` activates, or any capture/upload step throws.

4. **Tests:**
   - [`glass-hud.test.ts`](../../apps/web/src/glass-hud/glass-hud.test.ts): Node unit tests covering 8-panel tracking & priority, DPR & normalized bounds, Clean View & `forced-colors`, pre-init bridge queuing & upload failure feedback, dirty-only `requestPaint` throttling, zero-alloc steady ticks, and runtime-throw DOM fallback.
   - [`glass-hud.browser.test.ts`](../../apps/web/src/glass-hud/glass-hud.browser.test.ts): Chromium DOM & `MessageChannel` browser tests verifying accessible DOM fallback (`backdrop-filter` + keyboard focus) and live HTML-in-Canvas upload -> CSS backdrop suppression -> Clean View suppression -> runtime-throw restoration.

## Verification

- **Part-1 Off-GPU Check (`28d54cc96`):** `TURBO_FORCE=true pnpm check --strict --browser=none` -> `pnpm check passed on 28d54cc96 in 90 s` (`20/20` repo checks `13.5 s`; `4/4` Turbo tasks uncached — `@arcward/web:lint`, `typecheck`, `build`, `test:node` `370/370` files / `2273/2273` tests). Part-1 Off-GPU Audit PASS posted by `@verifier`.
- **Browser Test Catch & Fix (`controller.ts`):** `glass-hud.browser.test.ts` caught that entering Clean View / `forced-colors` pruned worker panel textures via `setPanels([])` while `controller.ts` retained `uploadedIds` & `panelSignatures`, preventing re-upload on exit when panel rects were unchanged. Cleared `uploadedIds`, `panelSignatures`, and `directTextures` on Clean View / `forced-colors` entry; `vitest run --project chromium-isolated src/glass-hud/glass-hud.browser.test.ts` passed `2/2` (`28 ms`) with real `MessageChannel` `ImageBitmap` transferable handoff and CSS backdrop toggling.
- **Part-2 Final Check:** Merged latest `origin/main` and verified full uncached `ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict` on the Ready PR head (see PR comment receipt).
