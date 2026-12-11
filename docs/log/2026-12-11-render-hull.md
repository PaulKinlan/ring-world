# 2026-12-11 — `render-hull` (#4953)

**Agent:** `[antigravity opus-5.5-high]` (`render-terrain`)  
**Issue:** `#4953` (`docs/tasks/render-hull.md`, wave 30, Idea G10 / `docs/design/60-the-hull-walk.md`)  
**Branch:** `antigravity/feat-4953-render-hull`  
**Depends on:** `#4951` (`worldgen-hull`, `PR #5149`), merged at `2c728b4de`. Render may not import worldgen (layer rule), so nothing here imports it. Hatches arrive by shape (`HullHatchInput` takes a worldgen `HullHatch` as is). The grid constants are mirrored by value and match the merged `packages/worldgen/src/hull/types.ts`: primary ribs 512 m, secondary ribs 64 m, plates 32 m, scar cell 2048 m, radiator cell 1024 m, rim roots from 0.86 of the half width.

## What changed

All new code is under `packages/render/src/hull/**`. Outside that folder there is only registration: one line in `frame/passes-lazy.ts`, the public exports in `src/index.ts`, `workbench/hull.html`, its card in `workbench/index.html`, and the count in `workbench-index.test.ts` (38 → 39).

- **`HullPass`** (`pass.ts`, `hull.wgsl`, flag `hull-walk`, order `PASS_ORDER.resolve - 40` = 760). Outside, it draws the whole picture with one fullscreen triangle, ray-traced in the ring's cross-section:
  - **The outer hull deck.** Girders every 512 m, ribs and stringers every 64 m, plate seams every 32 m, and 4 m panels with grime close up. Also patch bays, impact scars, radiator fields with fins and a dull glow, rim-wall buttress roots toward the band edges, and hatch collars (hazard stripes, recessed well, four slow beacons, all under 1.5 Hz). Marker lights sit at every 512 m girder crossing.
  - **Line filtering.** Every line train is box-filtered over the pixel's footprint along `s` and `u`. It blends to its average over the last octave before it would alias, and it is evaluated inside one period so f32 precision near 2048 m cannot turn flat tops into noise.
  - **Bump.** One pattern sample per pixel, with the bump taken from screen-space derivatives.
  - **The rim walls** seen from past the band's edge, with 40 m courses.
  - **The far side of the ring.** Its lit floor is seen past the band edges. Its light comes from `@arcward/light` `lightAt` at 128 samples round the circumference, uploaded each frame, so day and night on the far arch follow the one light function. Detail fades with footprint.
  - **The star.** Hidden by the ring everywhere under the band; it appears only once the line to it clears the rim wall tops, with a soft edge across its disc. Stars and the galaxy band have per-star flux kept constant as stars shrink, so they don't sparkle.
  - **No air.** No haze, no sky passes. Light comes from the suit lamp and the emissives, plus the star where it can reach the outward-facing deck (orbital light only).
- **Inside costs nothing.** With no view set the pass draws nothing and uploads nothing. Its only GPU resource is one 768 B uniform buffer. Uniforms are re-uploaded only when they change, and always on the first frame after a change of side.
- **`HullFrameGate` / `isPassSuppressedOutside`** (`policy.ts`). This is the one place that decides what runs outside. Every pass from the shadow maps up to the resolve is suppressed, plus the named atmosphere work elsewhere (`atmosphere-hifi` at `prepare`, `atmo-hifi-apply`, `airglow-limb`, `sky`, `clouds`). The hull, resolve, post and debug passes keep running.
  - Each change of side calls `resetHistory()` on every pass that has one, so no temporal target written on one side is read on the other.
  - `HullPass` keeps its gate in step with its view, using `ctx.passes`.
  - `filterInto` gives the renderer a per-frame, zero-allocation filter.
  - Wiring that filter into `Renderer`'s loop is outside this task's `owns` and is filed as a follow-up (see below).
- **`scene.ts`.** Holds the camera basis (outward "up": hull below, stars above when level), an allocation-free float64 scene resolver and uniform packer, and a float64 CPU mirror of what each line of sight meets (`traceHullRay`: hull, rim wall, far ring, star or space) that the tests use.
- **Precision.** On a great ring the deck angle under the eye is around 1e-11 rad, and a fast-math `atan2` has about 1e-7 rad absolute error, which is kilometres on the deck. The shader uses the ratio and its series for small angles, plus 2048 m cell phases computed on the CPU in f64, so the pattern is exact anywhere round or across the ring.

## Tests

- `src/hull/hull.test.ts` (Node, 20 tests):
  - Registration and flag.
  - The shader declares the right block and has no reserved names.
  - **Outside, no atmosphere, sky, cloud, water or ground pass runs.**
  - The gate filters with no allocation.
  - **History resets once per change of side.**
  - The basis is orthonormal with "up" pointing outward.
  - The deck is met at exactly the clearance on small and great rings.
  - A small ring curves away (the horizon dip).
  - **The star is hidden under the band and visible past the rim wall tops.**
  - The far ring is seen past the edge at sNorm + 0.5, and the rim wall's outer face is seen.
  - The uniform block is finite, carries the light function's day/night strip, and keeps the nearest four hatches sorted.
  - The CPU uniform build stays well inside a frame: about 27 µs normalised, asserted at a 10× ceiling of 2 ms.
  - The pass with a stand-in device: inside it draws nothing and uploads nothing. Outside it makes 1 draw and uploads only on change. **Going in and back out leaves nothing stale** (history reset, fresh upload). It coalesces into the shared colour pass, using the depth-attached pipeline when needed. It frees its buffer on destroy and drops a stale init.
- `src/hull/pass.browser.test.ts` (WebGPU, 2 tests):
  - Inside is black. Outside, the deck is lit under the lamp and the sky stays dark. Back in is black, and back out again gives a byte-identical picture.
  - Past the band edge the lit far ring shows where the CPU mirror says.
  - Verified on Metal 3 WebGPU (`src/hull/pass.browser.test.ts` `2/2` PASS in `306ms` standalone / `43ms` in suite).

## Real GPU (Apple Metal 3, Chrome for Testing, workbench `hull.html` at 1920×1080 high)

`0` GPU validation errors and `0` console errors in every run.

| View | `gpu.hull` p50 (2 rounds, interleaved) | Trivial constant fullscreen pass, same session |
| --- | ---: | ---: |
| great ring, deck under the lamp (pitch −0.35) | 2.52–2.59 ms | 0.75–1.34 ms |
| great ring, gazing level to the horizon | 2.29–2.30 ms | 1.24 ms |
| small ring, deck curving away (12 m up) | 2.13 ms | 1.11–1.15 ms |
| small ring, past the band edge (wall, star, far ring) | 1.54–1.55 ms | 1.06 ms |
| orbital ring, deck lit by the star | 2.30–2.33 ms | 1.06 ms |

- **Budget.** The task's budget is 2 ms hero GPU for the hull and sky together.
  - Raw p50 is **1.5–2.6 ms**. On this machine an unloaded GPU stays at low clocks: a pass that writes a constant colour to every pixel measures 1.06–1.24 ms here. The workbench runs no other pass.
  - The hull shader itself costs **about 0.5–1.4 ms** on top of that floor.
  - `obs` histograms are bucketed, so p50s land on bucket edges (about 8 % apart).
  - Resolution scaling confirms the cost is pixel-bound: great-ring level view `0.64 ms` at 960×540 against `2.27 ms` at 1920×1080.
  - Getting here took three steps: one pattern sample per pixel (derivative bump instead of three taps), background only where the deck does not cover the pixel, and skipping hatch/scar work once sub-pixel. Together they took the first build's 1.9–3.1 ms raw down to the numbers above.
  - The PR carries `needs-gpu-check` for a matched-clock (loaded) measurement in the full app.
- **No shimmer on the ribs.** I moved the eye 0.37 m a frame along `s` across the ribs, level-ish gaze (pitch −0.12), great ring, and took the mean absolute luma change on the far-deck band between consecutive frames. It came to **0.19 mean / 0.26 worst (of 255)**.
  - The first build showed strong moiré rings on the deck. The cause was f32 precision when differencing the line integral near 2048 m, plus box filtering of 4 m panels near their period. Both are fixed: lines are evaluated within one period, and each blends to its average over the last octave.
- **The scale of the hull reads**:
  - girder and rib lines recede to the horizon;
  - the small ring visibly curves away;
  - hatch beacons stand out in the dark;
  - the band edge, rim wall and star appear only past the edge.

![Great ring: the deck under the suit lamp, a hatch ahead](./2026-12-11-render-hull/great-deck-lamp.png)
![Great ring: level gaze, ribs and girders to the horizon](./2026-12-11-render-hull/great-deck-level.png)
![Small ring: 12 m up, the deck curving away, a hatch's beacons](./2026-12-11-render-hull/small-curving-away.png)
![Small ring: past the band edge, the rim wall, the far ring and the star](./2026-12-11-render-hull/small-past-edge.png)
![Orbital ring: the deck lit by the star outside the ring](./2026-12-11-render-hull/orbital-deck-lit.png)

## Left for later (filed as `#5174` and `#5175`)

- `Renderer` should consult `HullFrameGate.filterInto` each frame while outside, so suppressed passes don't encode at all. Today the gate decides, and history resets on each change of side. Skipping the encodes is in `frame/renderer.ts`, outside this task's `owns`.
- The near-field deck could be drawn from `hullSurface` samples (a patch texture, like the arch telescope's) so scars, radiators and spill pipes sit exactly where worldgen puts them. The shader's girder/rib/plate grid and the hatches already line up; scars and radiators are placed by the shader for now.

## Verification

- `biome check`, `tsc --noEmit`: PASS. Repo checks (`19/19`, including `lintWgslSource` `0` findings): PASS.
- Targeted WebGPU browser test (`pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/hull/pass.browser.test.ts`): `1/1` file, `2/2` tests PASS (`306ms`).
- Full uncached `TURBO_FORCE=true pnpm check --strict` on `d992ee3e8` (merged `origin/main` `733706121`, `0` cached): `pnpm check passed on d992ee3e8 in 88 s`:
  - `@arcward/render:test:node`: `314/314` files, `2247/2247` tests PASS (including `src/hull/hull.test.ts` `20/20`, `passes-lazy.test.ts`, `workbench-index.test.ts`).
  - `@arcward/web:test:node`: `344/344` files, `2062/2062` tests PASS.
  - `@arcward/render:test:browser` (Metal 3): `188 passed | 1 skipped (189)` files, `553 passed | 1 skipped (554)` tests PASS (including `src/hull/pass.browser.test.ts` `2/2`).
  - `@arcward/web:test:browser`: `chromium-isolated` `118/118` (`399/399`) + `vitest.copy` `22 passed | 1 skipped (23)` (`72 passed | 2 skipped (74)`) PASS.
