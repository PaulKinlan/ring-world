# Non-WebGPU mobile fallback path for adapter-null Android devices

- Status: proposed
- Date: 2026-12-19
- Decided by: waiting for Paul (see ../questions/2026-12-19-non-webgpu-mobile-fallback.md)

## Context

On Paul's Samsung Android Chrome 159 device, `navigator.gpu` is present in both the page and the
render worker, yet `requestAdapter()` returns `null` for `high-performance`, default, `low-power`,
and `forceFallbackAdapter: true` (issues `#7279`, `#7280`). Separately, a week of
`web.gpu.compat` telemetry (`docs/questions/2026-12-18-compat-level.md`) showed 0 of 12
adapter-null visitors rescued by WebGPU compatibility mode. Issue `#7294` asks for a reviewed
architecture, options comparison, and task plan before any implementation begins.

This also intersects decision D5 (`0012` / `2026-12-09-own-renderer-for-models`), which made raw
WebGPU a hard requirement and forbade third-party rendering engines.

Options compared in `docs/design/78-non-webgpu-mobile-fallback.md`:

- **Option A (Recommended): Scoped lazy-loaded raw WebGL2 traversal renderer** in a sibling
  package `packages/render-webgl2` (`@arcward/render-webgl2`, layer 6), zero third-party
  rendering engines, 0 B added to WebGPU initial or worker bundles, 4 minimal GLSL ES 3.00 passes
  (sky/curved arch, terrain tiles, ocean/water, simplified instanced buildings/props) at a 30 fps
  mobile budget behind `?flags=webgl2-fallback` and `?renderer=webgl2`.
- **Option B: Expanded 2D/Canvas atlas & photo-preview fallback** building on
  `apps/web/src/fallback/` — lets non-WebGPU visitors browse coordinates, shared links, and
  soundscapes without 3D traversal.
- **Option C: Explicit unsupported hardware mode + actionable guidance** (status quo from `#7282`
  and `apps/web/src/gpu-help/`) — zero renderer maintenance, permanently excludes adapter-null
  Android/Samsung phones from playing.

## Proposed decision

Accept **Option A**: build the scoped, lazy-loaded raw WebGL2 mobile traversal renderer in
`packages/render-webgl2` behind `?flags=webgl2-fallback` (Waves 61–64, 5 PRs), amending D5 solely
to allow an in-house raw WebGL2 fallback backend when WebGPU cannot obtain an adapter or device
(keeping raw WebGPU as primary and preserving zero third-party rendering engines).

## Consequences if accepted

- Waves 61–64 (`contract-webgl2-backend`, `webgl2-backend-core`, `webgl2-terrain-sky`,
  `webgl2-props-water`, `webgl2-web-fallback-wiring`) open for implementation behind
  `?flags=webgl2-fallback` (default OFF until real-Android hardware sign-off).
- WebGPU users incur 0 B of WebGL2 bundle cost and zero changes to `packages/render` WebGPU
  passes or browser tests.
- Visual parity with the M1.5 WebGPU pipeline is explicitly excluded; WebGL2 sessions display an
  honest `Compatibility 3D` badge and emit privacy-safe `render.backend` telemetry (coarse vendor
  group only, never raw `UNMASKED_RENDERER_WEBGL`).
- Existing `#7282` help panel and `?flags=preview-fallback` remain as the last-resort fallback
  when a device lacks both WebGPU and WebGL2.
- If Paul chooses Option B or Option C instead, Waves 61–64 close as not planned; Option B
  opens a smaller 2D atlas/preview task in `apps/web/src/fallback/`, and Option C requires no
  further renderer work.
