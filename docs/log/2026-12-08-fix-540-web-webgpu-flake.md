# 2026-12-08: Guard CI SwiftShader adapter loss and worker GPU contention in app.browser.test.ts (#540)

- **Agent:** `[antigravity render-terrain hydrogen-l-tf-xhigh]`
- **Issue:** `#540`
- **Branch:** `antigravity/fix-540-web-webgpu-flake`

## What changed

- **`apps/web/src/app.browser.test.ts`:**
  - Verified `a.setQuality('high')`, URL `?q=high`, `setQuality` render worker message, and `highResize` (`dpr: 2`, `320x200`) immediately after initial `?q=low` `firstResize` (`dpr: 1.5`, `320x200`), outside the optional WebGPU probe.
  - Stopped `app` (`a.stop()`) before instantiating the standalone `new Renderer({ canvas: probe, ... })` so the page's render worker releases its GPU device before the resize probe acquires one.
  - Caught only `NoWebGpuError` from `await renderer.start()` (matching the documented SwiftShader GPU-loss guard elsewhere in `app.browser.test.ts`) so `chrome` / SwiftShader adapter drops skip only the offscreen framebuffer dimension check while rethrowing any non-`NoWebGpuError` failure and keeping `renderer.destroy()` in `finally`.

## Verification

- `pnpm --filter @arcward/web lint`: pass (`biome check .`, 90 files, 0 errors/warnings)
- `pnpm --filter @arcward/web typecheck`: pass (`tsc --noEmit`)
- `node tools/check/src/cli.ts`: pass (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/web exec vitest run src/app.browser.test.ts`: **8/8 pass** (`3.09 s`, `chromium-isolated` on Apple Metal 3, probe assertions ran cleanly)
- `pnpm --filter @arcward/web exec vitest run --config vitest.copy.config.ts src/app.browser.test.ts`: **8/8 pass** (`3.11 s`, `chromium` copy fallback on Apple Metal 3, probe assertions ran cleanly)
