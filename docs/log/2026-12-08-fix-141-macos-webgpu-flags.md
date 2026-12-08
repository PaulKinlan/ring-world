# Fix macOS headless Chromium WebGPU worker test failure (#141)

- **Tool / model:** Antigravity (`gemini-4-neon-high`)
- **Date:** 2026-12-08
- **Issue:** #141
- **Branch:** `antigravity/fix-141-macos-webgpu-flags`

## Root cause

`packages/testkit/src/browser.ts` unconditionally passed `--enable-features=Vulkan --use-angle=vulkan` to headless Chromium and relied on Playwright's default `chromium_headless_shell` binary. On macOS (Apple Silicon):

1. Forcing `--use-angle=vulkan` on macOS broke WebGPU adapter acquisition inside a dedicated render worker (`OffscreenCanvas`), causing `packages/render/src/frame/worker.browser.test.ts` to fail with `fatal: "GPU device could not be recreated: no WebGPU adapter"`.
2. Even after removing the Vulkan flags on macOS, Playwright's default `chromium_headless_shell` lacked a full GPU process on macOS so `gpu.debug` / `gpu.tonemap` timestamp query readback stalled in `worker.browser.test.ts`.

## Changes

- `packages/testkit/src/browser.ts`:
  - Added `webgpuLaunchArgs(platform = process.platform)` so `--enable-features=Vulkan --use-angle=vulkan` is only applied on `linux` (preserving the Linux/SwiftShader headless fix from #24), while macOS (Metal) and other hosts pass `['--enable-unsafe-webgpu']`.
  - Added `webgpuLaunchOptions(executablePath, platform)` which passes `channel: 'chromium'` on `darwin` (full Chrome for Testing in new headless mode, matching `tools/trace` and `tools/bench`) unless `ARCWARD_CHROMIUM` is explicitly set.
- `packages/testkit/src/index.ts`: Exported `webgpuLaunchArgs` and `webgpuLaunchOptions`.
- `packages/testkit/src/index.test.ts`: Added unit tests covering Linux, macOS, Windows, and `ARCWARD_CHROMIUM` override behavior.

## Verification (macOS arm64)

- `pnpm test testkit`: 2 test files, 6/6 tests passed.
- `pnpm test render`: 7 test files, 21/21 tests passed (including `src/frame/worker.browser.test.ts` with `gpu.debug` and `gpu.tonemap` histograms).
- `pnpm test web`: all isolated and copy-fallback browser tests (`app.browser.test.ts`, `bench.browser.test.ts`, `skeleton.browser.test.ts`) passed.
- `pnpm --filter @arcward/testkit typecheck && pnpm --filter @arcward/testkit lint && node tools/check/src/cli.ts`: passed.
