# Log: 2026-12-08 — Fix `#605` SwiftShader CI Timeout in `groundcover/pass.browser.test.ts`

- **Agent:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Issue:** `Closes #605`

## Cause
`packages/render/src/groundcover/pass.browser.test.ts:327` packed 5 separate WebGPU `Renderer` + `TerrainPass` + `GroundCoverPass` harnesses and 10 sequential `captureFrame()` readbacks inside a single `it(...)` test with a hardcoded `45_000 ms` timeout, causing `afterEach` cleanup to defer until test end and triggering SwiftShader CI timeouts under concurrent test execution.

## Change
- Split the `#535` integration test into three isolated `it(...)` cases (`sunVis` eclipse gating, floating-origin rebase wind invariance, short-vs-tall blade wind displacement) with explicit `90_000 ms` per-test SwiftShader budgets, prompt `destroy()` calls between harnesses in the blade-height case, and shared `makeFlatGrassGrid` / `attachUniformWind` helpers.
- Preserved 100% of existing assertions with zero tolerance or threshold changes.

## Checks
- `biome check`, `@arcward/render` `tsc --noEmit`, `node tools/check/src/cli.ts`, and `groundcover/pass.browser.test.ts` on headless Chromium Metal 3.
