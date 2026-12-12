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
3. **[`packages/render/src/frame/hifi-hooks.ts`](../../packages/render/src/frame/hifi-hooks.ts)** (`597` LOC `<= 600`) & **[`packages/render/src/frame/renderer.ts`](../../packages/render/src/frame/renderer.ts)** (`1852` LOC `< 1867` frozen cap):
   - Extended `HifiFrameContext` with `sceneBackdropView`, `sceneBackdropTexture`, `sceneBackdropIsHdr`, plus `populatePostOverlayContext`, `clearPostOverlayContext`, `syncPostOverlayContextForPass`, `hasPostOverlayPass`, `flushPostToneMapHooks`, `beginPostPassContext`, `endPostPassContext`, `encodeFallbackToneMap`, and `finishPostOverlayFrame`.
   - Updated `Renderer` so both M1.5 `PostPass` (`850`) and fallback `ToneMap` encode BEFORE any `PASS_ORDER.post < order < PASS_ORDER.debug` pass, delivering live `outputView`, `outputTexture`, `outputFormat`, and non-aliasing HDR `sceneBackdropView`, deferring `Renderer`'s `postToneMapHooks` until after `< PASS_ORDER.debug` overlays finish (so `captureFrame` / `captureOneShot` capture the composited HUD), and clearing overlay targets before `PASS_ORDER.debug` (`900`) and in `finally`.
4. **Exports & Tests:**
   - Re-exported `glass-hud` public surface from [`packages/render/src/glass-hud/index.ts`](../../packages/render/src/glass-hud/index.ts) and [`packages/render/src/index.ts`](../../packages/render/src/index.ts).
   - Added Node tests ([`render-pass.test.ts`](../../packages/render/src/glass-hud/render-pass.test.ts)) and WebGPU Chromium integration tests ([`render-pass.browser.test.ts`](../../packages/render/src/glass-hud/render-pass.browser.test.ts)).

## Verification

- **Part-1 off-GPU check (`780e7a528`):** `TURBO_FORCE=true pnpm check --strict --browser=none` passed in `46 s` (`20/20` repo checks, `7/7` Turbo tasks, `@arcward/render` `328/328` files / `2387/2387` Node tests, `@arcward/web` `373/373` files / `2294/2294` Node tests, `bundle-budget: passed`).
- **Part-2 Metal 3 WebGPU targeted verification (post-`origin/main` `5a2d534ea` merge):**
  - `biome check` + `tsc --noEmit` on `@arcward/render`: `0` issues (`renderer.ts` `1852 <= 1867`, `hifi-hooks.ts` `597 <= 600`, `glass-hud-pass.ts` `611 <= 611`).
  - Node tests (`src/glass-hud/render-pass.test.ts` + `src/frame/renderer.test.ts`): `2/2` files, `26/26` tests passed.
  - WebGPU Chromium (`--project chromium-isolated`): `5/5` files (`render-pass.browser.test.ts` `1/1` in `26 ms`, `glass-hud-pass.browser.test.ts` `2/2` in `53 ms` with `1920x1080` `4` panels `p50=0.1180 ms` / `p95=0.1225 ms <= 0.15 ms` Metal 3 budget, `capture.browser.test.ts` `2/2`, `renderer.browser.test.ts` `9/9`, `hifi.browser.test.ts` `4/4`), `18/18` tests passed (`2.97 s` total), zero validation errors.
  - Full uncached `ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict` executed on final commit SHA and posted as PR `#5521` check receipt comment.
