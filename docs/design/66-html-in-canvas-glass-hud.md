# 66. Shader-Composited HTML-in-Canvas Frosted-Glass HUD (`#5378`)

Status: **implemented (`?flags=glass-hud` opt-in wired end-to-end across `@arcward/render`, `@arcward/web`, Options toggle & Flag Hub; 3D `world-screens` graduated to `world-objects` core defaults with `lowStart` bypass).**
Parent deep sweep: `#5374`. Related: `#5378`, `#4897`–`#4901` (`docs/design/44-screens-in-the-world.md`), decision `2026-12-07-ui-html-in-canvas`.

## 1. Goal & Principles

Give Arcward's pared-back HUD subtle, luminous, diegetic sci-fi craft polish **without losing a single pixel of accessibility, text crispness, screen-reader fidelity, or plain-DOM compatibility**:

1. **100% Real DOM Underneath (Progressive Enhancement):**
   Every panel remains a live HTML/CSS subtree (`role`, `aria-*`, keyboard focus, text selection, native font shaping, i18n formatting). When the browser lacks HTML-in-Canvas or WebGPU, the identical DOM panels render as crisp plain DOM overlays (`panel-fallback`).
2. **Reuse Existing HTML-in-Canvas Infrastructure:**
   Build on `@arcward/ui`'s isolated Chrome HTML-in-Canvas seam (`packages/ui/src/world-screens/html-in-canvas.ts`), supporting `content="drawable"` (`Chrome 155` `GPUQueue.drawElementImageToTexture`), legacy `layoutsubtree` (`Chrome 150` `copyElementImageToTexture` + `requestPaint()`), and worker `captureElementImage` transfer.
3. **Subtlety & WCAG AA (`>= 4.5:1`) Always Win:**
   Frosted refraction, world-light edge sheen, and optional subtle craft visor curvature frame the scene gently — they never obscure HUD text. An adaptive luminance-driven dark glass scrim guarantees `>= 4.5:1` foreground text contrast over blinding snowfields, solar glare, clouds, and dark ring night alike.
4. **Zero-Cost When Idle, `<= 0.15 ms` When Active:**
   No active panels -> zero GPU render passes, zero buffer writes, zero allocations. Active panels (up to 8 at once) composite in a single `loadOp: 'load'` pass in `<= 0.15 ms` on Apple Metal 3 (`1440p` / Retina).

## 2. Architecture

### 2.1 Render Pass Order & Target Ownership (`GlassHudPass`)

- `GLASS_HUD_PASS_ORDER = PASS_ORDER.post + 20` (`870`): strictly after `PASS_ORDER.post` (`850`, exposure/bloom/ACES tone mapping) and strictly before `PASS_ORDER.debug` (`900`).
- Target format: draws directly onto the swapchain / canvas output texture (`bgra8unorm`, `rgba8unorm`, `bgra8unorm-srgb`, `rgba8unorm-srgb`, or `rgba16float` extended HDR canvas) with `loadOp: 'load'`, `storeOp: 'store'`, and premultiplied alpha blending (`one / one-minus-src-alpha`).
- Backdrop source (`sceneTex`): samples the live scene/resolved/bloom-seeded texture (`ctx.sceneBackdropView ?? ctx.targets?.historyWrite ?? ctx.targets?.views?.sceneCopy ?? ctx.colorView`) for the 6-tap frosted glass interior blur and luminance estimation.
- Separate entry points (`fsSrgbEncode` vs `fsLinearTarget`) replace WGSL `override` constants so Metal 3 pipeline creation avoids pipeline-constant compile traps.

### 2.2 Shader Math (`packages/render/src/glass-hud/glass-hud.wgsl`)

All SDF, corner radius, and screen UV coordinates stay strictly in `f32` so Retina displays (`2880×1800`+) never suffer `f16` coordinate rounding seams.

1. **Instanced Rounded Quad (`vs`):**
   Up to `MAX_GLASS_HUD_PANELS = 8` panels, 4-vertex `triangle-strip` per panel padded by `4 px` for the outer ambient rim glow. Unused slots collapse outside clip space.
2. **Exact `f32` Rounded-Box SDF:**
   Analytical `1 px` anti-aliasing (`clamp(0.5 - dist, 0.0, 1.0)`) on the panel body and a `1.25 px` inner bevel + soft outer bloom halo (`0..3.5 px`).
3. **6-Tap Frosted Backdrop Refraction:**
   Samples a hexagonal 6-tap kernel (`radius ~ 4–6 px` scaled by `refractionPx`, zeroed when `reducedMotion > 0.5`) across `sceneTex`, with gentle optional radial visor micro-distortion (`visorCurvature`) in craft/suit mode. HDR backdrops (`isHdrBackdrop > 0.5`) apply lightweight `exposure`-scaled filmic compression matching post tone mapping before computing perceived luminance.
4. **Adaptive WCAG AA Contrast Scrim (`>= 4.5:1`):**
   Computes backdrop perceived luminance `L_bg = dot(frostedSrgb, vec3(0.2126, 0.7152, 0.0722))` (linearized `relativeLuminance`), then drives the dark translucent backing (`#0c121a` base tint) smoothly from `0.62` alpha over dark night sky up to `0.90` alpha over blazing snow/clouds (or `>= 0.92` when `highContrast > 0.5`). Both WGSL and the TypeScript mirror (`computeAdaptiveScrimAlpha`) guarantee `contrastRatio >= 4.5` for light HUD foregrounds (`>= 0.85` sRGB) across the entire `[0, 1]` backdrop range.
5. **World-Light Fresnel & Specular Rim:**
   Projects `frame.sunDir.xy` onto the rounded border outward normal and tints a delicate (`<= 0.24` max) edge sheen with `frame.sunColor.rgb * frame.sunDir.w`, giving the illusion of beveled optical glass catching the ring's star and arch light without washing out interior glyphs.
6. **Premultiplied HTML-in-Canvas Overlay:**
   Samples each panel's HTML texture via `textureSampleLevel(..., 0.0)` in uniform control flow, normalizes straight vs premultiplied alpha and sRGB vs linear upload formats, and composites cleanly over the frosted backing.

### 2.3 Accessibility & User Preferences

- **`prefers-reduced-motion`:** Sets refraction shimmer and visor curvature offsets to `0`; reduces sun specular flash variation while preserving crisp static glass depth.
- **`prefers-contrast: more` / `forced-colors: active`:** Boosts scrim opacity (`>= 0.92`) for high-contrast mode; yields cleanly to system forced colors via plain DOM styling.
- **Fallback Guarantee:** If `probeWorldScreenSupport` reports `supported: false` or WebGPU initialization fails, panels remain standard DOM overlays with `backdrop-filter: blur(...)` CSS styling and zero lost controls.

## 3. Rollout Plan & 3D `world-screens` Graduation (`#5378`)

1. **Slice 1 (this design + `packages/render/src/glass-hud/**`):**
   Standalone `GlassHudPass`, pure WCAG contrast & packing helpers, Metal 3 WGSL shader, workbench, unit tests, and Metal 3 WebGPU browser tests + GPU timing (`<= 0.15 ms` budget).
2. **Slice 2 (`?flags=glass-hud` runtime wiring, `apps/web` + `packages/ui`):**
   - Wire `packages/render/src/glass-hud/pass.ts` (`flag = 'glass-hud'`) and extend `Renderer` (`packages/render/src/frame/renderer.ts`) to supply `outputView` / `outputTexture` / `outputFormat` and `sceneBackdropView` to post-tonemap overlay passes (`PASS_ORDER.post < order < PASS_ORDER.debug`).
   - Add an `@arcward/ui` `GlassHudHost` adapter wrapping `packages/ui/src/world-screens/html-in-canvas.ts` that registers visible HUD slabs (`hud-telemetry`, `hud-compass`, `hud-toast`, craft HUD) with pixel rects updated only on `ResizeObserver` / `onpaint`.
   - Keep `layoutsubtree` subtree interactive (`pointer-events` + keyboard focus untouched in DOM while visible pixels are composited through WebGPU).
3. **3D `world-screens` Graduation (`?flags=world-screens`, `#4897`–`#4901`):**
   - Register Chrome HTML-in-Canvas origin trial token for `arcward.app` so `?flags=world-screens` runs on stock Chrome without `chrome://flags`.
   - Graduate **Craft Cockpit** (`apps/web/src/world-screens/cockpit`) and **Ring Atlas Tablet** (`apps/web/src/world-screens`) to default-on when Chrome HTML-in-Canvas is detected (with seamless DOM fallback elsewhere), followed by **Transit Departure Boards** at stations.

## 4. Performance & Memory Budgets

| Metric | Target | Measured in |
| --- | --- | --- |
| Idle cost (`0` active panels) | `0` GPU draws, `0` buffer writes | `glass-hud-pass.browser.test.ts` |
| Warm Metal 3 GPU time (4 panels, `1080p` / `1440p`) | `<= 0.15 ms` (`p95`) | `glass-hud-pass.browser.test.ts` |
| Uniform buffer size | `544 B` (`136` floats, max 8 panels) | `glass-hud.test.ts` |
| Steady-state per-frame JS allocations | `0` bytes | `glass-hud-pass.ts` |
| Minimum foreground contrast (`L_bg in [0, 1]`) | `>= 4.5:1` (WCAG AA) | `glass-hud.test.ts` |
