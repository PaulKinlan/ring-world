# Raise WebGPU browser test waitFor timeout in render (#222)

- **Tool / model:** Antigravity (`gemini-4-neon-high`)
- **Date:** 2026-12-08
- **Issue:** #222
- **Branch:** `antigravity/fix-222-render-waitfor-timeout`

## Root cause

`packages/render/src/sky/pass.browser.test.ts` (and `packages/render/src/frame/renderer.browser.test.ts`) used a 5,000 ms default `waitFor` timeout. When a Layer-1 change (such as `@arcward/detmath`, PR #215) causes Turbo to run all 9 downstream packages and all 17 `@arcward/render` test files concurrently on a 2-core SwiftShader GitHub Actions runner, WGSL shader compilation + first pass init can take > 5 s and hit `Error: timed out`.

## Changes

- `packages/render/src/sky/pass.browser.test.ts`: Raised default `waitFor` timeout from `5000` to `20_000` ms (well within `TEST_TIMEOUT_MS = 60_000`).
- `packages/render/src/frame/renderer.browser.test.ts`: Raised default `waitFor` timeout from `5000` to `20_000` ms for the same reason.

## Verification

- `pnpm --filter @arcward/render typecheck && lint && test`: 17 test files, 74/74 tests passed (6.80 s on macOS Apple Silicon; `sky/pass.browser.test.ts` 6/6 in 252 ms, `frame/renderer.browser.test.ts` 5/5 in 141 ms, `terrain/pass.browser.test.ts` 7/7 in 5.35 s, `frame/worker.browser.test.ts` 1/1 in 5.07 s).
- `node tools/check/src/cli.ts`: passed (layers, imports, determinism, task files).
