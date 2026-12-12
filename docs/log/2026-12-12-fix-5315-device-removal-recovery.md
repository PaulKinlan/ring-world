# 2026-12-12: Real GPU device-removal recovery and fatal UI attribution (#5315)

- **Branch:** `antigravity/fix-5315-device-removal-recovery` (base: `origin/main` `94ee790d5`)
- **Claim:** `#5315` assigned, commented `[antigravity hydrogen-l-tf-high] Claimed 2026-12-12 18:55Z`.

## Root cause

1. `Renderer.#onLost` tried `this.#setup()` only once at `0 ms` immediately on `device.lost`. During a real D3D12 TDR / GPU driver reset (`DXGI_ERROR_DEVICE_HUNG` / `DXGI_ERROR_DEVICE_REMOVED`), `requestDevice` or `requestAdapter` in the render worker fails transiently until the driver/GPU process finishes resetting.
2. `createGpu` iterated all `buildFeatureRequestAttempts(adapter.features)` variants (`subgroups`, `shader-f16`, base) even when `requestDevice` threw a device/adapter-removal error (`DXGI_ERROR_DEVICE_REMOVED`, `device lost`).
3. `classifyRenderFatal` in `apps/web/src/gpu-help/text.ts` checked `/no WebGPU adapter/i` before `/device lost|could not be recreated/i`, so `GPU device could not be recreated: no WebGPU adapter` was misclassified as `'no-adapter'` and showed the `"Your browser can't use the graphics card right now"` Chrome-flags troubleshooting panel (and triggered `web.gpu.compat` telemetry probes in `compat-request/watch.ts`).
4. When classified as `'device-lost'`, `apps/web/src/app.ts` rendered a static red error string without a reload action for the player.

## Changes

- **`packages/render/src/device/device.ts`:**
  - Moved and extended `isDeviceLossError` (`DEVICE_LOSS_MESSAGE` now includes `DXGI_ERROR_DEVICE_(REMOVED|HUNG|RESET)` and checks `name` + `message`).
  - Short-circuits `createGpu`'s feature-stripping retry loop immediately when `isDeviceLossError(err)` is true.
- **`packages/render/src/frame/renderer.ts`:**
  - Re-exports `isDeviceLossError` from `device.ts`.
  - Adds `RendererOptions.recoveryRetryDelaysMs` (default `[150, 350, 750]`) and `#sleepRecovery` / `#recoveryToken` so `#onLost` retries device creation across transient driver-reset failures (`DXGI_ERROR_DEVICE_REMOVED`, `no WebGPU adapter`, etc.) with cancellable backoff that aborts cleanly on `destroy()` or superseded recovery.
  - Guards `#setup()` cleanup with `this.#setupGen === gen` so an outer setup rejection never tears down a newly recovered device's resources.
  - Reports post-loss missing-adapter exhaustion via `GPU device could not be recreated after device loss (...): graphics adapter unavailable` instead of misleading `: no WebGPU adapter` text.
- **`apps/web/src/gpu-help/text.ts` & `apps/web/src/mobile/quality/unsupported.ts`:**
  - Checks `/device lost|could not be recreated|DXGI_ERROR_DEVICE_(?:REMOVED|HUNG|RESET)/i` before `/no WebGPU adapter|WebGPU is not available/i` and `/requestDevice/i`.
  - Adds `'device-lost'` copy to `gpuHelpText`.
- **`apps/web/src/app.ts`:**
  - Adds `showDeviceLost` to attach a `"Reload to recover"` button (`[data-action="reload-recover"]`) to `opts.message` on `'device-lost'` fatal errors while preserving existing `message.textContent` prefix expectations.
- **Tests:**
  - `packages/render/src/device/device.test.ts`
  - `packages/render/src/frame/renderer.test.ts`
  - `apps/web/src/gpu-help/text.test.ts`
  - `apps/web/src/compat-request/watch.test.ts`
  - `apps/web/src/app.test.ts`

## Verification

- Pending full `TURBO_FORCE=true pnpm check --strict --browser=none` and `[chromium-slot]` full `TURBO_FORCE=true pnpm check --strict`.
