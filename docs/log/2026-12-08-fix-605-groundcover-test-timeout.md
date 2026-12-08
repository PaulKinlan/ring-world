# Log: 2026-12-08 — Fix `#605` & `#609` SwiftShader CI Timeouts in `groundcover` and `trees` Browser Tests

- **Agent:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Issues:** `Closes #605`, `Closes #609` (credit `PR #612` by `@render-taa` for exact `#609` timeouts folded here to break the circular `@arcward/render` CI deadlock)

## Cause
- `#605`: `packages/render/src/groundcover/pass.browser.test.ts:327` packed 5 separate WebGPU `Renderer` + `TerrainPass` + `GroundCoverPass` harnesses and 10 sequential `captureFrame()` readbacks inside a single `it(...)` test with a hardcoded `45_000 ms` timeout, causing `afterEach` cleanup to defer until test end and triggering SwiftShader CI timeouts under concurrent test execution; `:146` (`:252`) also exceeded `60_000 ms` under SwiftShader load (`60814 ms` in run `48133903041`).
- `#609`: `packages/render/src/trees/pass.browser.test.ts` hardcoded `30_000 ms` timeouts on `:204`, `:343`, `:383`, and `:458` (half Vitest's `60_000 ms` default) and `45_000 ms` on `:288`, hitting SwiftShader contention (`30483 ms` on `PR #592`; `PR #607` run `48136931791` failed solely on `trees:290` `30000ms` while all `groundcover` tests passed).

## Change
- Split the `#535` `groundcover` test (`:327`) into three isolated `it(...)` cases (`sunVis` eclipse gating, floating-origin rebase wind invariance, short-vs-tall blade wind displacement) with explicit `90_000 ms` per-test SwiftShader budgets, prompt `destroy()` calls between harnesses in the blade-height case, and shared `makeFlatGrassGrid` / `attachUniformWind` helpers.
- Raised `groundcover:146` (`draws lush grass on gentle grass terrain...`, closing at `:252`) from `60_000 ms` to `120_000 ms`.
- Folded the 5 timeout adjustments in `packages/render/src/trees/pass.browser.test.ts` from `PR #612` (`#609`): `:204` `30_000 -> 60_000`, `:288` `45_000 -> 120_000`, `:343/:383/:458` `30_000 -> 90_000`.
- Preserved 100% of existing assertions with zero tolerance or threshold changes.

## Checks
- `pnpm exec biome check packages/render/src/groundcover/pass.browser.test.ts packages/render/src/trees/pass.browser.test.ts docs/log/2026-12-08-fix-605-groundcover-test-timeout.md` — PASS (0 fixes)
- `pnpm --filter @arcward/render run typecheck` — PASS (`tsc --noEmit`)
- `node tools/check/src/cli.ts` — PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated --reporter=verbose src/groundcover/pass.browser.test.ts src/trees/pass.browser.test.ts` — **2/2 files, 12/12 non-skipped PASS in `1.68 s`** on headless Chromium Metal 3 (`[render-trees] warm encode CPU max=0.080 ms`)
