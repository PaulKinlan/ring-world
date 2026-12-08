# Log: 2026-12-08 — Fix `#605` SwiftShader CI Timeout in `groundcover/pass.browser.test.ts`

- **Agent:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Issue:** `Closes #605`

## Cause
`packages/render/src/groundcover/pass.browser.test.ts:327` packed 5 separate WebGPU `Renderer` + `TerrainPass` + `GroundCoverPass` harnesses and 10 sequential `captureFrame()` readbacks inside a single `it(...)` test with a hardcoded `45_000 ms` timeout, causing `afterEach` cleanup to defer until test end and triggering SwiftShader CI timeouts under concurrent test execution.

## Change
- Split the `#535` integration test (`:327`) into three isolated `it(...)` cases (`sunVis` eclipse gating, floating-origin rebase wind invariance, short-vs-tall blade wind displacement) with explicit `90_000 ms` per-test SwiftShader budgets, prompt `destroy()` calls between harnesses in the blade-height case, and shared `makeFlatGrassGrid` / `attachUniformWind` helpers.
- Raised `:146` (`draws lush grass on gentle grass terrain...`, closing at `:252`) from the `60_000 ms` default to `120_000 ms` after observing SwiftShader contention timeouts (`60814 ms` in run `48133903041`; moved `, 120_000` from `:325` to `:252`).
- Preserved 100% of existing assertions with zero tolerance or threshold changes.

## Checks
- `pnpm exec biome check packages/render/src/groundcover/pass.browser.test.ts docs/log/2026-12-08-fix-605-groundcover-test-timeout.md` — PASS (0 fixes)
- `pnpm --filter @arcward/render run typecheck` — PASS (`tsc --noEmit`)
- `node tools/check/src/cli.ts` — PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated --reporter=verbose src/groundcover/pass.browser.test.ts` — **6/6 non-skipped PASS in `1.32 s`** on headless Chromium Metal 3 (`1ms`, `200ms`, `48ms`, `28ms`, `29ms`, `72ms`)
