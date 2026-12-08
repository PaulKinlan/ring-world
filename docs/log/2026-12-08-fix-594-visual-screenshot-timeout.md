# Fix `#594`: `tools/bench/visual` Playwright navigation & screenshot timeouts

- **Tool:** Antigravity (swarm worker `render-taa`)
- **Date:** 2026-12-08
- **Issue:** Closes `#594`
- **Branch:** `antigravity/fix-594-visual-screenshot-timeout`

## Cause

`tools/bench/visual/runner.ts` called `page.goto(targetUrl, { waitUntil: 'domcontentloaded' })` (line 404) and `page.screenshot({ type: 'png' })` (line 437) with Playwright's bare `30_000 ms` default, and `probeWorkerWebGpu` (line 244) also used `30_000 ms`. Under concurrent SwiftShader CI (`PR #366` `48129945316`, `PR #362` `48130190824`), frame readback or multi-view contention exceeded `30_000 ms` on `page.screenshot` or `420_000 ms` on the 4-view `visual.test.ts:248` test wrapper.

## Changes

- `tools/bench/visual/runner.ts`:
  - Exported `VISUAL_GOTO_TIMEOUT_MS = 90_000`, `VISUAL_SCREENSHOT_TIMEOUT_MS = 120_000`, and `VISUAL_SCREENSHOT_OPTIONS = { type: 'png', timeout: VISUAL_SCREENSHOT_TIMEOUT_MS }`.
  - Applied `VISUAL_GOTO_TIMEOUT_MS` to both `page.goto` calls (`probeWorkerWebGpu` and per-scene navigation) and `VISUAL_SCREENSHOT_OPTIONS` to `page.screenshot(...)`.
- `tools/bench/visual/visual.test.ts`:
  - Added a unit test checking `VISUAL_GOTO_TIMEOUT_MS`, `VISUAL_SCREENSHOT_TIMEOUT_MS`, and `VISUAL_SCREENSHOT_OPTIONS`.
  - Raised the 4-view software comparison test wrapper timeout from `420_000 ms` to `600_000 ms` to cover worst-case concurrent SwiftShader settles without weakening image tolerances (`channelThreshold = 16`, `maxDiffRatio = 0.025`).
- `docs/log/2026-12-08-fix-594-visual-screenshot-timeout.md`: this session log.

## Verification

- `pnpm --filter @arcward/tool-bench exec biome check .`: passed (`50` files checked, `0` errors).
- `pnpm --filter @arcward/tool-bench typecheck`: passed.
- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/tool-bench test`: **7/7 files, 35/35 tests passed in `12.10 s`** (`visual.test.ts` `10/10` in `11.73 s`, all 4 baselined reference views passing on `apple · metal-3`: `ref-first-light` `0.05%`, `ref-from-the-ridge` `0.00%`, `ref-into-the-star` `0.04%`, `ref-long-dusk` `0.00%`).
