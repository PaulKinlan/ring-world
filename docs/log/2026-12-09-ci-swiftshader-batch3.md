# Session Log: CI SwiftShader Batch 3 (`@arcward/render` browser test tiering & fixture reuse)

- **Tool / Model:** `antigravity gemini-flash-next` (`@render-post`)
- **Date:** 2026-12-09
- **Refs:** `#2047`, `#1496`, `#1519`
- **Owned Scope:**
  - `packages/render/src/shadows/pass.browser.test.ts`
  - `packages/render/src/shadows/heightfield.browser.test.ts`
  - `packages/render/src/shadows/cascade-part.browser.test.ts`
  - `packages/render/src/sky/pass.browser.test.ts`
  - `packages/render/src/weather-terminator/pass.browser.test.ts`
  - `docs/log/2026-12-09-ci-swiftshader-batch3.md`

## Goal

Adopt `isSoftwareWebGpuAdapter` / `tierForAdapter` (`packages/render/src/testing/software-adapter.ts`) strictly when `isSoftwareWebGpuAdapter(adapter) === true` and reuse safe intra-suite `Renderer` / `GPUDevice` fixtures across these 5 remaining un-tiered `@arcward/render` browser suites so headless SwiftShader CI runs reliably without timeouts, while keeping 100% of assertions and 100% of Apple Metal 3 hardware workloads unchanged.

## Work in Progress

- Initialized branch `antigravity/perf-render-ci-swiftshader-batch3` from `origin/main` (`0bff1c89`).
- Auditing each suite's adapter usage, framebuffer sizes, loop/frame counts, and repeated `Renderer`/`GPUDevice` creation.
