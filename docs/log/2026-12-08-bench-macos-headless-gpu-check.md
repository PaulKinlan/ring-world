# Session log: 2026-12-08-bench-macos-headless-gpu-check

- **Tool / Model:** Antigravity (`gemini-flash-worker`)
- **Date:** 2026-12-08 (11:22 UTC)
- **Branch:** `antigravity/fix-bench-macos-headless-gpu-check`

## Problem

On macOS, `pnpm bench --gpu-check <task-id>` previously flipped `headless = false` (`tools/bench/src/args.ts:145`), launching a foreground Google Chrome for Testing window that repeatedly stole desktop focus during overnight/background real-GPU checks. However, `tools/bench/src/runner.ts:79` already launches Chrome for Testing (`channel: 'chromium'`) in headless mode on `darwin`, which uses `--headless=new` with `--enable-unsafe-webgpu` to acquire the hardware `apple · metal-3` adapter (`timestamps: true`) cleanly in the background.

## Changes

- `tools/bench/src/args.ts`:
  - Added optional `platform: string = process.platform` parameter to `parseBenchArgs`.
  - Kept `headless: true` by default for `--gpu-check` when `platform === 'darwin'` (unless `--headed` is explicitly passed), while preserving the `headless: false` default on Linux/Windows where headless SwiftShader falls back to software rendering.
- `tools/bench/src/runner.ts` & `tools/bench/gpu-checks/{render-core,render-sky,render-terrain,render-atmosphere,walking-skeleton}.ts`:
  - Forward `--headless` / `--headed` to standalone GPU-check scripts (`standaloneScriptArgs`), share `resolveGpuScriptHeadless` + `standaloneBrowserLaunchOptions` across all 5 scripts so `render-core`, `render-sky`, etc. also use headless Metal Chrome for Testing on `darwin` instead of opening foreground windows.
- `tools/bench/src/args.test.ts` & `tools/bench/src/runner.test.ts`:
  - Updated `--gpu-check` default tests across both `darwin` (headless by default, `--headed` override) and `linux` (headed by default, `--headless` override), plus standalone script forwarding tests.

## Verification

- `pnpm --filter @arcward/tool-bench test && pnpm --filter @arcward/tool-bench typecheck && pnpm --filter @arcward/tool-bench lint && node tools/check/src/cli.ts`
- Verified `pnpm -s bench --headless --duration 2 small-ring-arch` acquires hardware `apple · metal-3` (`gpuMode: hardware`, `timestamps: true`) in headless background mode without stealing focus.
