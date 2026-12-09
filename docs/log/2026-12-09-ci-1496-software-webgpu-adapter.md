# Log: `ci-1496-software-webgpu-adapter` (`#1496`)

- **Date:** `2026-12-09`
- **Tool / Model:** `[antigravity gemini-flash-next]` (`worldgen-terrain`)
- **Issue:** `#1496` (`enhancement`, `size-S`)
- **Branch:** `antigravity/ci-1496-software-webgpu-adapter`

## Summary of Changes

Implemented centralized WebGPU software-rasterizer classification and render test tier sizing utilities under `packages/render/src/testing/**` (`0` edits to `packages/render/src/system-space/**`, `packages/core`, or `pnpm-lock.yaml`):

- [`packages/render/src/testing/software-adapter.ts`](../../packages/render/src/testing/software-adapter.ts):
  - `isSoftwareWebGpuAdapterInfo(info)` and `isSoftwareWebGpuAdapter(adapterOrWrapper)`: checks both `GPUAdapter.isFallbackAdapter` and `GPUAdapterInfo.isFallbackAdapter` plus software/CPU driver identifiers (`swiftshader`, `llvmpipe`, `softpipe`, `lavapipe`, `microsoft basic render`, `software`, `warp`, `cpu`), while keeping hardware GPUs (`apple`/`metal-3`, `nvidia`, `amd`) strictly hardware.
  - `tierForAdapter(adapterOrWrapper, opts?)`: selects compact `320x180`/`4`-frame (`hero: 640x360/4`) test tiers on CI/software adapters (`< 3 s` under SwiftShader) and `1920x1080`/`24` (`hero: 2560x1440/24`) tiers on hardware GPUs, with finite integer validation for overrides.
- [`packages/render/src/testing/software-adapter.test.ts`](../../packages/render/src/testing/software-adapter.test.ts): Node unit tests covering fallback flags, CI/software rasterizers, `{ adapter }` `Gpu` wrappers, hardware silicon classification, default presets, and override clamping.

## Verification

| Check | Result | Notes |
| --- | --- | --- |
| `biome check` (`packages/render/src/testing/`) | PASS | `0` errors, `0` warnings |
| `node tools/check/src/cli.ts` | PASS | Layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now |
| `pnpm --filter @arcward/render typecheck` | PASS | `tsc --noEmit` |
| `pnpm --filter @arcward/render exec vitest run --project node` | PASS (`118/118` files, `744/744` tests, `3.77 s`) | `src/testing/software-adapter.test.ts` `2/2` (`4 ms`) |
