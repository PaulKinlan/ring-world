# 2026-12-09 — Fix WeatherPass Z-up wet-surface grazing/ripple axes, async pipeline init, and standalone view cleanup (#1460)

- **Tool / model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Issue:** #1460
- **Branch:** `antigravity/fix-1460-weather-zup-lifecycle`

## What changed
- `packages/render/src/weather/weather.wgsl`:
  - Fixed wet-surface grazing angle (`abs(viewDir.z)` instead of cross-ring `abs(viewDir.y)`) and ground-plane puddle ripples (`rel.x * 1.3 + rel.y * 1.1` instead of vertical `rel.z`) to match Ringworld's Z-up camera-relative frame.
  - Guarded `depthTex` `textureLoad` coordinate clamping with `max(dims - vec2<i32>(1), vec2<i32>(0))`.
- `packages/render/src/weather/pass.ts`:
  - Upgraded `init()` to prefer `await device.createRenderPipelineAsync(...)` (with sync fallback for minimal mocks), allocating `paramsBuffer` after async compile behind `#initToken` stale cancellation so `destroy()`/re-`init()` mid-compile never leaks GPU buffers.
  - Guarded coalesced `shared.encoder.setViewport` / `setScissorRect` with `typeof ... === 'function'`.
  - Wrapped standalone `beginRenderPass` in `try/finally` calling `rp?.end()` and clearing `#colorAttachment.view` unconditionally.
- `packages/render/src/weather/weather.test.ts`:
  - Added regression tests covering Z-up grazing/ripple WGSL expressions, async pipeline stale-init cancellation without buffer leak, standalone `#colorAttachment.view` release, and minimal `sharedColorPass` encoder safety.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models`)
- `@arcward/render` `typecheck` (`tsc --noEmit`) & `lint` (`biome check .`, 426 files): PASS (0 errors)
- `@arcward/render` Node (`src/weather/weather.test.ts`): 1/1 file, 5/5 tests PASS (`185 ms`; CPU model+pack `605 ns/frame`)
- `@arcward/render` Chromium WebGPU (`src/weather/pass.browser.test.ts`): 1/1 file, 2/2 tests PASS (`185 ms`)
