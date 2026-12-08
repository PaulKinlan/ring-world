# Interactive `?flags=shader-debug` Mode Switcher, Pixel Probe & Budget Strip (#265)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Date:** 2026-12-08
- **Contract PR:** `PR #554` (`packages/core/src/messages.ts` additive `ShaderDebugMode`, `ShaderDebugProbe`, `setShaderDebug`, `probeShaderDebug`, `shaderDebugProbe`)
- **Issue:** Closes `#265`

## Changes

1. **Shared WGSL unprojection & on-demand 1x1 pixel probe (`packages/render/src/shader-debug/`):**
   - Extracted `loadDepthChecked`, `unprojectPixel`, and `reconstructSurfaceNormal` into `common.wgsl` so `shader-debug.wgsl` and `probe.wgsl` share identical reversed-Z depth decoding and outward normal reconstruction without duplicating shader math.
   - Added `ShaderDebugProbeSampler` (`probe.ts`) and `ShaderDebugPass.requestProbe(normX, normY)`: lazily initializes compute pipeline and staging buffers (`16 B` uniform req, `32 B` storage output, `32 B` `MAP_READ` readback) only on first probe invocation, coalesces rapid hover requests so at most one readback runs at a time, decodes `depth`, radial `distanceM`, camera-relative `worldPos`, and outward `normal` (returning `depth: 0`, `distanceM: Infinity`, `worldPos: null`, `normal: null` on sky), and destroys all GPU buffers cleanly on teardown. Zero extra pass or allocation occurs while idle or when `?flags=shader-debug` is inactive.
2. **Zero-reload render worker wiring (`packages/render/src/frame/renderer.ts`, `packages/render/src/worker.ts`):**
   - Added `Renderer.setShaderDebug(mode, splitX)` (updating active `ShaderDebugPass` uniforms in place and preserving requested state across async pass init / device recovery) and `Renderer.probeShaderDebug(normX, normY)`.
   - Handled `setShaderDebug` and `probeShaderDebug` -> `shaderDebugProbe` inside `startRenderWorker`.
3. **Lazy dev overlay & GPU pass budget strip (`apps/web/src/flags/shader-debug.ts`, `apps/web/src/integration/shader-debug-overlay.ts`):**
   - Keeps `?flags=shader-debug` lightweight in the main bundle by dynamically importing `shader-debug-overlay.ts` (`7.74 kB` / `3.14 kB` gzip lazy chunk).
   - Provides click + keyboard (`1`–`4`) zero-reload mode pills (`Split`, `Depth`, `Normals`, `Distance`), live split divider slider (`split` mode), `[P] Probe` crosshair capture layer + `Center` sample readout, and an `obs` hub sink surfacing `gpu.sky`, `gpu.terrain`, `gpu.atmosphere`, and `gpu.tonemap` (plus additional `gpu.*` passes) against `FRAME_BUDGET_MS.gpu`.

## Checks & Measurements

- `pnpm exec biome check`: `0` errors across all touched files.
- `pnpm exec turbo run typecheck --concurrency=3`: **25/25 packages** pass.
- `node tools/check/src/cli.ts`: passes (layers, imports, determinism, task files, WGSL lint).
- `pnpm --filter @arcward/render exec vitest run --project node src/shader-debug/pass.test.ts`: **4/4** tests pass (`2 ms`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/shader-debug/pass.browser.test.ts src/frame/renderer.browser.test.ts` (Apple Metal 3): **2/2 files, 9/9 tests pass in `1.31 s`** (`renderer.browser.test.ts` `6/6` `159 ms`, `pass.browser.test.ts` `3/3` `292 ms` verifying zero-allocation unflagged probe rejection, live `setShaderDebug`, datum `(0, 0, +1)` compute readback, and sky `depth = 0`).
- `pnpm --filter @arcward/web exec vitest run --project node`: **18/18 files, 112/112 tests pass in `2.21 s`** (including `flags/shader-debug.test.ts` `3/3`).
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/shader-debug.browser.test.ts src/skeleton/skeleton.browser.test.ts`: **2/2 files, 11/11 tests pass in `18.90 s`** (and re-verified `shader-debug.browser.test.ts` **1/1 `4 ms`** after fixing `pointer-events: auto` on `probeLayer`).
- `pnpm --filter @arcward/web build`: `dist/assets/shader-debug-overlay-*.js` emitted as a lazy `7.76 kB` (`3.14 kB` gzip) chunk.
- **Built-app headless Chromium E2E (`apps/web/dist`, `/r/amber-hollow?flags=shader-debug&telemetry=off`, Apple Metal 3):** verified zero-reload mode pills (`Depth`/`Normals`/`Distance`), `[P] Probe` crosshair layer capture (`0.500, 0.500` sky vs `0.500, 0.861` terrain -> `z 0.002963`, `dist 17.8 m`, `pos (-17.52, -0.01, -3.29) m`, `norm (0.102, -0.005, 0.995)`), live GPU budget chips (`sky 0.75ms`, `terrain 1.51ms`, `atmosphere 0.82ms`, `tonemap 0.98ms`, `shader-debug 0.94ms`), `0` console/page errors.
