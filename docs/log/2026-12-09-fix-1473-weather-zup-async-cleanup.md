# 2026-12-09 — `fix-1473-weather-zup-async-cleanup` (`WeatherPass` Z-up grazing/ripples, async pipeline init, and attachment cleanup)

**Tool / Model:** Antigravity (Gemini 4 Neon)  
**Issue:** #1473  
**Branch:** `antigravity/fix-1473-weather-zup-async-cleanup`

## What changed

1. **Arcward Z-up wet-surface grazing & horizontal puddle ripples (`packages/render/src/weather/weather.wgsl`):** Switched grazing sheen from Y-up `abs(viewDir.y)` to Arcward's Z-up `abs(viewDir.z)` (`x = +s, y = +u, z = +h`), puddle ripples from `(rel.x, rel.z)` to horizontal `(rel.x, rel.y)`, and sky fallback `rel` to `vec3(0.0, 0.0, 1.0)`.
2. **Async pipeline compilation & post-await buffer allocation (`packages/render/src/weather/pass.ts`):** Switched `WeatherPass.init()` to `await device.createRenderPipelineAsync(...)` (with sync fallback for minimal mocks) and moved `paramsBuffer` allocation after the `#initToken` check so mid-init `destroy()` allocates zero GPU buffers.
3. **Standalone `#colorAttachment.view` release & coalesced viewport guards (`packages/render/src/weather/pass.ts`):** Moved `this.#colorAttachment.view = ctx.colorView` and `beginRenderPass` inside `try/finally` calling `rp?.end()` and clearing `this.#colorAttachment.view = undefined`; added `typeof ... === 'function'` guards around `shared.encoder.setViewport`/`setScissorRect`.
4. **Regression tests (`packages/render/src/weather/weather.test.ts`):** Asserted async pipeline compilation, mid-init `destroy()` zero-buffer cancellation, Z-up grazing & horizontal ripple WGSL, and `rp.end()` + `#colorAttachment.view === undefined` on draw throw.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/render typecheck`: PASS
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/render lint`: PASS (`426` files, `0` issues)
- Node `packages/render/src/weather/weather.test.ts`: **1/1 file, 4/4 tests PASS** (`609 ns/frame`)
- Chromium WebGPU `packages/render/src/weather/pass.browser.test.ts`: **1/1 file, 2/2 tests PASS** (`196 ms`)
