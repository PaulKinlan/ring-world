# Fancy HTML-in-Canvas UI: Graduate 3D `world-screens` and Build Shader-Composited Glass HUD

- Status: accepted
- Date: 2026-12-12
- Decided by: Paul, 2026-12-12 11:07 PST (card response on `#5378`, selecting "Both")

## Context

Arcward already implements `?flags=world-screens` (`#4897`–`#4901`, `apps/web/src/world-screens/` + `packages/render/src/world-screens/pass.ts`) using Chrome's HTML-in-Canvas (`<canvas layoutsubtree>` + `texElementImage2D`) for the 3D Ring Atlas tablet, transit station departures boards, and Flycycle/Ship cockpit panels, plus `?flags=ui-survey-callouts` — both currently OFF by default. Meanwhile, the main 2D HUD (`packages/ui`) renders as plain DOM overlays without WebGPU optical integration.

## Decision

Pursue **both** tracks under `#5378`:

1. **Graduate 3D `world-screens`:** Polish and graduate the built 3D in-world HTML-in-Canvas surfaces (starting with Flycycle/Ship cockpit displays and the hand-held Ring Atlas tablet) from flag-only experiments into core visual craft on supported WebGPU browsers, with clean fallback behavior where unsupported.
2. **Build a subtle shader-composited HTML-in-Canvas glass HUD (progressive enhancement):** Render the pared-back 2D HUD through WebGPU via HTML-in-Canvas (`texElementImage2D` / `drawElementImage`) so panels gain subtle live HDR world-light refraction, frosted-glass tinting from sky/arch luminance, and gentle rim sheen:
   - Preserve 100% real semantic DOM underneath (`tabindex`, ARIA, keyboard focus, screen readers, text selection, crisp DPI scaling, and `forced-colors` compliance).
   - Provide an automatic, zero-jank plain-DOM fallback on browsers lacking `<canvas layoutsubtree>` / `texElementImage2D`.
   - Enforce calm visual restraint (`#5374`) so glass refraction enhances atmospheric immersion rather than adding busy chrome.

## Consequences

- `#5378` coordinates UI (`packages/ui`, `apps/web/src/world-screens`) and WebGPU compositor work (`packages/render`) behind capability detection and clean feature boundaries.
- Mobile and low-tier GPU presets can gracefully bypass heavy glass blur/refraction passes while keeping identical accessible DOM interaction.
