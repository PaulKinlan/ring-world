---
id: render-craft
title: "First-person craft framing, boost plumes, shock cones, and skim trails (#331)"
milestone: M2
wave: 13
package: packages/render
owns:
  - packages/render/src/craft/**
  - packages/render/src/frame/renderer.ts   # additive setCraftState() + CraftPass forwarding
  - packages/render/src/worker.ts           # handle MainToRender setCraftState when ready
  - apps/web/src/craft/bridge.ts            # forward sim 'craft' telemetry to render worker
  - tools/bench/gpu-checks/render-craft.ts  # headless Metal 3 perf + flash-check harness
depends_on: [contract-craft, sim-craft-bridge, ui-craft, render-core, render-hifi-integration, render-atmosphere-hifi, render-post]
critical_path: false
size: M
design: [01-physics-and-scale.md, 08-performance-and-observability.md, 13-fast-travel.md, 18-hud-and-screen-layout.md, 21-player-movement-and-camera.md, 30-accessibility.md, 33-visual-target.md, 34-rendering-pipeline.md]
---

## Goal

Give the three M2 personal craft tiers behind `?flags=craft` (`suit`, `flycycle`, `ship` from
accepted decision `2026-12-08-flying-craft-in-m2`, `#331`) first-person visual grounding
and motion readability without cluttering the sightline or costing anything when disabled:
an optional peripheral dash glow for `'suit'` boost, a sleek lower-rim nose cowl and twin
wind-vanes with low-altitude dust/water-spray skim wake for `'flycycle'`, and minimal
atmospheric-entry canopy struts, Mach compression shimmer (fading cleanly to `0` in vacuum
as `airDensity -> 0`), and HDR pulse-boost exhaust streaks for `'ship'`. All geometry,
trails, and plumes render inside one auto-discovered pass (`packages/render/src/craft/pass.ts`)
behind `?flags=craft` (`CRAFT_FLAG`), coalescing into `ctx.sharedColorPass` when available
and emitting `0` draws and `0` GPU allocations when unmounted or unflagged.

## Consumes

- From `@arcward/core`:
  - `CRAFT_FLAG`, `CraftTier`, `CraftTelemetry`, `FRAME_UNIFORMS_WGSL`, `PASS_ORDER`,
    `RenderPass`, `RenderPassFactory`, `RingSpec` (`contract-craft`).
  - Tiny additive `contract` prerequisite (`MainToRender` in `packages/core/src/messages.ts`,
    landed in its own `contract` PR before `worker.ts`/`bridge.ts` wiring):
    `| M<'setCraftState', CraftTelemetry>` so `apps/web/src/craft/` can forward throttled
    `sim` `'craft'` telemetry to the render worker without altering `ViewSnapshot`.
- From `@arcward/render`:
  - Auto-discovery in `packages/render/src/frame/passes.ts` (`export const flag = CRAFT_FLAG`).
  - `HifiFrameContext` / `ctx.sharedColorPass` (`ColorPassCoalescer` in
    `packages/render/src/frame/coalesce.ts`) and `SCENE_COLOR_FORMAT` (`rgba16float` HDR,
    upstream of `PASS_ORDER.resolve = 800` and `PASS_ORDER.post = 850`).
  - `Renderer.passes` / `Renderer.setShaderDebug` routing pattern in
    `packages/render/src/frame/renderer.ts` and `packages/render/src/worker.ts`.
- From `ui-craft`:
  - Existing `?flags=craft` lazy controller in `apps/web/src/craft/` receiving `'craft'`
    (`CraftTelemetry`) events from `sim`.

## Produces

- **`packages/render/src/craft/`** (`pass.ts`, `craft.wgsl`, `particles.ts`, `craft.test.ts`,
  `pass.browser.test.ts`, `workbench.ts`):
  - `export const flag = CRAFT_FLAG` (`'craft'`).
  - `export const CRAFT_PASS_ORDER = PASS_ORDER.clouds + 20` (`330`, strictly after
    `atmosphere` `300`, `clouds` `310`, `micro-life` `320`, and strictly before `resolve`
    `800` / `post` `850`).
  - `CraftPass implements RenderPass`:
    - Pure `computeCraftVisualUniformsInto(...)` helper in `particles.ts` (zero DOM/WebGPU,
      strictly `Number.isFinite` guarded, `Math.hypot`-free hot path):
      - Smooths incoming `10 Hz` `CraftTelemetry` (`rollRad`, `boostActive`, `speedMps`,
        `airDensity`, `altAglM`, `overWater`) toward render frame rate (`dt`-clamped EMA).
      - Honors `reducedMotion`: caps visual bank angle to `<= 0.035 rad` (`~2 deg`), removes
        peripheral radial dash streaks, and disables pulse-shock oscillation.
      - Respects `<= 3 Hz` photosensitivity flash limits (`2026-12-08-r8-accessibility-photosensitivity`)
        via monotonic smooth boost ramp (`>= 250 ms` rise/fall) with zero strobe pulses.
    - Lower-rim procedural screen-aligned silhouette & canopy framing (`<= 14%` bottom
      viewport height so central landscape sightlines and sky horizon arch stay clear):
      - `'suit'`: zero foreground frame; peripheral bottom-edge thrust warmth strictly while
        `boostActive` is true.
      - `'flycycle'`: curved anodized twin-spar cowl + energy/trim LED notch + procedural
        low-altitude (`altAglM <= 6 m`) ribbon particles tinted dusty ochre over terrain or
        aerated cyan-white spray when `overWater === true`.
      - `'ship'`: minimal dark chamfered canopy corner struts + nose bow tint + Mach plasma
        compression glow driven by `clamp(airDensity, 0, 1) * smoothstep(250, 900, speedMps)`
        (automatically fading to exact `0` in vacuum) + HDR pulse exhaust streaks when boosting.
    - Coalescing & early-out:
      - Zero GPU draws when `tier === 'none'` or `tier === 'suit' && !boostActive` and all
        fade timers have decayed to `0` (`0.000 ms` GPU cost when walking).
      - Appends directly into `(ctx as HifiFrameContext).sharedColorPass.encoder` when open
        without a mismatched depth attachment (`!shared.hasDepth`), falling back to a single
        `loadOp: 'load'` `rgba16float` pass otherwise; pre-allocates one `GPUBuffer` uniform
        block (`<= 128 B`) + ring-buffered instance buffer (`MAX_TRAIL_INSTANCES = 64`) on
        `init()`, zero per-frame allocations in `encode()`.
- **`packages/render/src/frame/renderer.ts`**, **`packages/render/src/worker.ts`**,
  **`apps/web/src/craft/bridge.ts`**:
  - Additive `Renderer.setCraftState(state: CraftTelemetry): void` forwarding telemetry to any
    active `CraftPass` instance; `worker.ts` handles `MainToRender` `'setCraftState'`
    (including in `early` before device ready); `bridge.ts` forwards sim `'craft'` events to
    the render worker only when `?flags=craft` is active.
- **`tools/bench/gpu-checks/render-craft.ts`**:
  - Standalone headless Metal 3 check measuring `gpu.craft` across `suit` boost, `flycycle`
    water skim, and `ship` Mach/vacuum climb (`laptop` & `hero` tiers) + `--flash-check`.

## Steps

1. Open the tiny additive `contract-render-craft` PR (`packages/core/src/messages.{ts,test.ts}`)
   adding `| M<'setCraftState', CraftTelemetry>` to `MainToRender` and `'setCraftState'` to
   `MESSAGE_TYPES`; wait for merge (or implement `packages/render/src/craft/**` pure math +
   pass in parallel using `@arcward/core`'s existing `CraftTelemetry`!).
2. Write unit tests first in `packages/render/src/craft/craft.test.ts` covering:
   - `discoverPasses()` discovery behind `?flags=craft` at `CRAFT_PASS_ORDER = 330`.
   - Zero active draws when unmounted or unboosting on foot (`shouldDraw === false`).
   - Vacuum fade (`airDensity === 0` -> zero Mach glow), `overWater` spray tint switch,
     `reducedMotion` bank clamp & streak suppression, and finite guards on `NaN` telemetry.
3. Implement `packages/render/src/craft/{particles.ts,craft.wgsl,pass.ts}` and browser WebGPU
   tests in `packages/render/src/craft/pass.browser.test.ts` (WGSL compilation, off-flag
   exclusion, pixel delta between unmounted/flycycle/ship-boost, `sharedColorPass` coalescing,
   and `init`/`destroy` GPU resource parity).
4. Wire `Renderer.setCraftState`, `packages/render/src/worker.ts`, and
   `apps/web/src/craft/bridge.ts` once `contract-render-craft` merges.
5. Run `pnpm check`, `packages/render` Node + Chromium WebGPU suites, and live Cloudflare
   preview check with `?flags=craft`.

## Definition of done

- Default pages without `?flags=craft` stay pixel-identical with `0` extra draws, `0`
  allocations, and `0` worker messages.
- `packages/render/src/craft/{craft.test,pass.browser.test}.ts` and `pnpm check` pass.
- `reducedMotion` and `<= 3 Hz` flash checks pass cleanly.
- Verified live on Cloudflare Preview URL with `?flags=craft` (`0` console/page/WebGPU
  validation errors across `Foot` -> `Suit` -> `Flycycle` -> `Ship`).

## Needs a real GPU

Run `pnpm bench --gpu-check render-craft` (and headless `tools/bench/gpu-checks/render-craft.ts`)
on Paul's Mac (`apple · metal-3`) and commit measurements to `docs/log/gpu/` before removing
`needs-gpu-check`:
- `gpu.craft` p95 `<= 0.15 ms` (`laptop 1920x1080`) / `<= 0.20 ms` (`hero 2560x1440`) when
  coalesced via `sharedColorPass` (standalone `rgba16float` pass `<= 0.45 ms`).
- `--flash-check` luminance oscillation `<= 3 Hz` during boost ignition/cutoff.
- Captures at `flycycle` sea-skim (`overWater`), `flycycle` terrain skim, and `ship`
  high-speed climb + vacuum fade verifying `<= 14%` lower viewport occlusion.

## Out of scope

- Expanding `ViewSnapshot` or `InputSnapshot` layouts (`packages/core/src/layouts/`).
- Modifying `sim` craft physics constants (`packages/sim/src/craft/`) or HUD panel DOM
  (`packages/ui/src/panels/craft/`).
- Procedural craft thruster/wind audio (separate `@arcward/audio` task under `#178`).
- Third-person chase camera or leaving the ring (`docs/design/29-leaving-the-ring.md`).
