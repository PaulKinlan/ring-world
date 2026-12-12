# Log: Track D Slice 2B-Render — Wire `GlassHudRenderPass` & Post-Tonemap Overlay Handoff into `@arcward/render` (`#5378`)

- **Date:** 2026-12-12
- **Refs:** `#5378`, `#5374`
- **Design:** [`docs/design/66-html-in-canvas-glass-hud.md`](../design/66-html-in-canvas-glass-hud.md), [`docs/decisions/2026-12-12-html-in-canvas-glass-hud-and-world-screens.md`](../decisions/2026-12-12-html-in-canvas-glass-hud-and-world-screens.md)
- **Branch:** `antigravity/feat-5378-glass-hud-render-wire`

## Summary of Changes

Wired `GlassHudPass` cleanly into `@arcward/render` (`100%` disjoint from `apps/web/**` and `README.md`, keeping `?flags=glass-hud` & `README.md` for Slice 2C):

1. **[`packages/render/src/glass-hud/glass-hud-pass.ts`](../../packages/render/src/glass-hud/glass-hud-pass.ts)** (`611` LOC `<= 611` frozen cap):
   - Added `get device(): GPUDevice | null` so `apps/web/src/glass-hud/render-bridge.ts` resolves the pass's `GPUDevice` directly without searching sibling passes.
2. **[`packages/render/src/glass-hud/render-pass.ts`](../../packages/render/src/glass-hud/render-pass.ts)** (`165` LOC `<= 600`):
   - Exports `GLASS_HUD_PASS_NAME = 'glass-hud'`, `GLASS_HUD_PASS_ORDER = 870`, `GlassHudPassHandle` (matching `apps/web/src/glass-hud/render-bridge.ts`), `GlassHudRenderPass`, `createGlassHudRenderPass`, `isGlassHudRenderPass`, and `default`.
   - Enforces post-tonemap / pre-present order (`GLASS_HUD_PASS_ORDER = 870`, `PASS_ORDER.post < 870 < PASS_ORDER.debug`), zero-cost idle/inactive skip, and finite non-zero viewport guards before calling `GlassHudPass.encode`.
   - Kept as `render-pass.ts` without a `GLASS_HUD_FLAG` constant in Slice 2B-Render because `flags-doc.test.ts`, `passes-lazy.test.ts`, and `flag-registry-single-source.test.ts` couple `src/*/pass.ts` / `*_FLAG` constants directly to `PASS_METADATA`, `apps/web/src/flags/*`, and `README.md` (wired together cleanly in Slice 2C).
3. **[`packages/render/src/frame/hifi-hooks.ts`](../../packages/render/src/frame/hifi-hooks.ts)** (`515` LOC `<= 600`) & **[`packages/render/src/frame/renderer.ts`](../../packages/render/src/frame/renderer.ts)** (`1858` LOC `< 1867` frozen cap):
   - Extended `HifiFrameContext` with `sceneBackdropView`, `sceneBackdropTexture`, `sceneBackdropIsHdr`, plus `populatePostOverlayContext`, `clearPostOverlayContext`, and `syncPostOverlayContextForPass`.
   - Updated `Renderer` so both M1.5 `PostPass` (`850`) and fallback `ToneMap` encode BEFORE any `PASS_ORDER.post < order < PASS_ORDER.debug` pass, delivering live `outputView`, `outputTexture`, `outputFormat`, and non-aliasing HDR `sceneBackdropView`, and clearing them before `PASS_ORDER.debug` (`900`).
4. **Exports & Tests:**
   - Re-exported `glass-hud` public surface from [`packages/render/src/glass-hud/index.ts`](../../packages/render/src/glass-hud/index.ts) and [`packages/render/src/index.ts`](../../packages/render/src/index.ts).
   - Added Node tests ([`render-pass.test.ts`](../../packages/render/src/glass-hud/render-pass.test.ts)) and WebGPU Chromium integration tests ([`render-pass.browser.test.ts`](../../packages/render/src/glass-hud/render-pass.browser.test.ts)).

## Verification

- Part-1 off-GPU check (`TURBO_FORCE=true pnpm check --strict --browser=none`) — pending run below.
- Part-2 WebGPU Chromium verification (`[chromium-slot]`) — queued after Part-1.
