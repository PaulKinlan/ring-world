# 2026-12-12 — Track D Slice 1: Frosted-Glass HTML-in-Canvas HUD Pass & Design 66 (`#5378`)

- **Task / Issue:** `Refs #5378, Refs #5374` (`plan(ui,render): Fancy HTML-in-Canvas UI — graduate 3D world-screens & build shader-composited diegetic glass/visor HUD`)
- **Branch:** `antigravity/feat-5378-glass-hud-pass`
- **Role:** `render-post`

## What Was Built (Slice 1)

1. **`docs/design/66-html-in-canvas-glass-hud.md` (Design 66):**
   - Full architectural specification for shader-composited frosted-glass HTML-in-Canvas HUD built atop `@arcward/ui`'s Chrome 150/155 `html-in-canvas.ts` seam (`content="drawable"` / `layoutsubtree` / `requestPaint`), preserving 100% real DOM accessibility, `prefers-reduced-motion`, `prefers-contrast: more` / `forced-colors`, and plain-DOM fallback.
   - Specifies Slice 2 runtime wiring (`?flags=glass-hud` + `Renderer` post-tonemap handoff) and the `#5378` `?flags=world-screens` graduation path (Craft Cockpit & Ring Atlas first).
2. **`packages/render/src/glass-hud/glass-hud.wgsl` + `glass-hud.ts` + `glass-hud-pass.ts` + `index.ts` + `workbench.ts`:**
   - Implemented `GlassHudPass` (`createGlassHudPass`, order `PASS_ORDER.post + 20 = 870`, named `glass-hud-pass.ts` without a `flag` export in Slice 1 to keep flag-registry PRs conflict-free).
   - Composites up to 8 rounded-rect HTML-in-Canvas `GPUTexture` panels with `f32` SDF/border/screen-UV math, subtle 6-tap frosted scene backdrop refraction (zeroed under `reducedMotion`), live world-light Fresnel/specular edge sheen (`frame.sunDir` / `frame.sunColor`), adaptive WCAG AA (`>= 4.5:1`) dark glass scrim across `[0, 1]` backdrop luminances (snow glare, clouds, mid-day arch, night sky), premultiplied/straight & `-srgb`/linear HTML texture support, and a strict `0`-draw idle short-circuit when `panels` is empty.
3. **Tests (`glass-hud.test.ts`, `glass-hud-pass.browser.test.ts`):**
   - Node tests covering WCAG `>= 4.5:1` contrast parity across `[0, 1]`, zero-alloc uniform packing (`544 B`), offscreen/hidden/NaN culling, `reducedMotion` / `highContrast`, WGSL checks, and `0`-draw short-circuit / lifecycle safety.
   - Real WebGPU Chromium tests validating `0`-draw idle behavior, live pixel readback contrast `>= 4.5:1` over snow (`[4.2, 4.4, 4.7]`), day, and night backdrops with zero validation errors, and hardware Metal 3 GPU timestamp budget (`<= 0.15 ms`).

## Verification & Measurements

- Running off-GPU check (`TURBO_FORCE=true pnpm check --strict --browser=none`) before Part-1 Draft PR, then full `TURBO_FORCE=true pnpm check --strict` + Metal 3 GPU timings under `[chromium-slot]`.
