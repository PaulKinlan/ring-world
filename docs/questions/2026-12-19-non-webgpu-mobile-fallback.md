# Which non-WebGPU fallback path should Arcward build for adapter-null Android phones (#7294)?

- Status: answered (see ../decisions/2026-12-19-non-webgpu-mobile-fallback.md)
- Asked: 2026-12-19 by antigravity (webgl2-architect), for design 78 / issue #7294
- Blocks: nothing (answered 2026-12-20: Paul ratified Option A; Waves 61-64 unblocked)

## Context

On Samsung Android Chrome 159 (`#7279`, `#7280`), `navigator.gpu` exists in page and worker yet
every `requestAdapter()` mode (including `low-power` and `forceFallbackAdapter: true`) returns
`null`, and a week of `web.gpu.compat` telemetry rescued 0 of 12 adapter-null visitors. Full
architecture, budgets, exclusions, and task breakdown are in
`../design/78-non-webgpu-mobile-fallback.md` and
`../decisions/2026-12-19-non-webgpu-mobile-fallback.md`. Choosing Option (a) amends D5 (`0012`)
only to allow a scoped, in-house raw WebGL2 fallback (still zero third-party rendering engines).

## Options

a) **Scoped lazy-loaded raw WebGL2 traversal renderer (Recommended).** Build a small 4-pass
   in-house WebGL2 backend in `packages/render-webgl2` (`0 B` on WebGPU boot) consuming existing
   sim, worldgen, terrain tiles, overview arch, water, and building batches at a 30 fps mobile
   budget behind `?flags=webgl2-fallback` / `?renderer=webgl2`. Size L (5 PRs across Waves 61–64,
   ~1.5–2 weeks across parallel agents + real-Android sign-off).
b) **Expanded 2D/Canvas atlas & photo-preview fallback.** Grow `apps/web/src/fallback/` into a
   2D ring atlas, coordinate explorer, and shared-link preview with Web Audio soundscape. No 3D
   traversal or gameplay. Size M (2–3 PRs, ~3–5 days).
c) **Explicit unsupported hardware mode + guidance only.** Keep `#7282` (`apps/web/src/gpu-help/`
   and `apps/web/src/mobile/quality/unsupported.ts`) plus the existing `?flags=preview-fallback`
   postcard. Zero ongoing renderer maintenance, but adapter-null Samsung/Android phones cannot
   play Arcward.

## Recommendation

Option (a). It is the only option that makes Arcward genuinely playable on adapter-null Android
phones while keeping WebGPU cold boot at `0 B` overhead, reusing 100% of sim/worldgen/HUD/shared
worlds, and staying strictly scoped to 4 minimal passes behind a reversible flag.

## Answer

Paul ratified **Option (a)** on 2026-12-20 — see
[`../decisions/2026-12-19-non-webgpu-mobile-fallback.md`](../decisions/2026-12-19-non-webgpu-mobile-fallback.md).
Waves 61–64 (`@arcward/render-webgl2` behind `?flags=webgl2-fallback` / `?renderer=webgl2`) are
unblocked for implementation.
