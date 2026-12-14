# 2026-12-11. How the sky passes draw a cylinder's light sources

- Status: accepted
- Date: 2026-12-11
- Decided by: Paul (card in thread "Finish O'Neill cylinder worlds", 2026-12-14 00:18 UTC: "Accept all four"); proposed by Claude

## Context

Decisions `2026-12-10-cylinder-light-sources` and `2026-12-11-cylinder-light-scenario-sources` give each closed cylinder a list of physical sources (`RingSpec.lightSources`) and a WGSL mirror of their model. Task `cylinder-light-sources-shader` draws them in the sky passes behind a flag with a hero and a laptop setting. That needs a way for a mounted pass to see a render flag (a `RenderPassFactory` takes no arguments and `FrameContext` has no flags), a uniform layout with a fixed size, and a rule for the tiers. The default page draws the sky with `HifiSkyPass` (`atmo-hifi` supersedes `render-sky`), so the M1 `SkyPass` alone would change nothing on the page.

## Decision

- **Both sky passes** draw the sources, from one shared module (`packages/render/src/sky/cylinder-sources.ts`): the same packing, the same CPU mapping for the camera's light and the same WGSL.
- **Render flags reach a pass through `setRenderFlags(flags)`**, which the `Renderer` calls on every mounted pass that has it, before its first frame, in the same way it already applies shader-debug and craft state. Passes read the flags they care about; nothing else changes.
- **A pipeline override per pass** (`SKY_CYL_SOURCES`, `HSKY_CYL_SOURCES`) selects the scheme-lit shader (`0`, every existing pipeline, unchanged), the hero tier (`1`) or the laptop tier (`2`). Scheme-lit pipelines upload the same uniform bytes as before, so the flag off is bit-identical.
- **Tiers follow the render quality**: `high` is hero (the strip loop of the WGSL mirror), `low` is laptop (the nearest landing patch in closed form, constant work per pixel and the same value, because landing patches never overlap). The flag is the off switch.
- **Cap: one window source and one lamp source per cylinder**, three `vec4` rows. Every preset has exactly one source. Sources beyond the cap are not drawn and raise one `obs.error` (`render.sky.cylinder-sources-over-cap`) per ring spec.
- **What the sources drive**: the surface light of the arch, the ground seen in the sky pass and the end caps, the camera's sky light, sun visibility and warmth (so the sky's brightness and the window cutout follow the mirrors), and a visible lamp line on the spin axis. The star disc and its glare stay on the ring's scheme.

## Consequences

- Other lit passes (terrain, trees, water) still take `frame.light`, the ring's scheme. Lighting them from the sources means putting the sources in the shared light block, a `packages/light` and `packages/core` change for a later task.
- A cylinder built on an artificial base ring still shows that scheme's own source (the axis-line hoop) beside the lamp line, as the star disc is still shown.
- Any later pass that needs a render flag after creation implements `setRenderFlags` rather than adding a new Renderer hook.
- Not chosen: wiring only `SkyPass` and forcing `?flags=no-atmo-hifi` in the bench (the page would not change); a runtime branch on a uniform instead of an override (every scheme-lit pipeline would carry the new code); a uniform array of sources (Apple Metal 3 fails on arrays of `vec4` passed by value, and no preset needs more than one source).
