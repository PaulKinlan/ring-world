# 2026-12-09 — Fix #2989 (cloud-lightning, cliff-spray, mcp-connect-v3, agent-explorer-v3)

- **Tool / Model:** Antigravity (`player-controller`, `gemini-flash-next`)
- **Issue:** Closes #2989 (post-merge regressions from #2934, #2929, #2927, and #2936)
- **Branch:** `antigravity/fix-2989-cloud-lightning-cliff-spray-mcp-agent-explorer`

## Summary of Changes

1. **`packages/render/src/cloud-lightning/*` (#2934):**
   - Moved `CLOUD_LIGHTNING_PASS_ORDER` from colliding `PASS_ORDER.clouds + 53` (`363`) / `PASS_ORDER.clouds + 74` (`384`, subsequently taken by `#3058` `summit-alpenglow`) to unused `PASS_ORDER.clouds + 116` (`426`) across `placement.ts`, `pass.ts`, `cloud-lightning.wgsl`, `pass.test.ts`, and `pass.browser.test.ts`.
   - Eliminated 256x PRNG collapse & correlated bit-shift reuse in `placement.ts` by introducing `mixHashU32(h, salt)` and deriving every cell attribute with an independent prime salt. Added source-guard and `[0, 1)` attribute spread unit tests in `pass.test.ts`.
   - Passed all 5 arguments to `applySharedColorViewport(shared.encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)` on the coalesced path and applied `applySharedColorViewport` (`setViewport` + `setScissorRect`) on the standalone render pass fallback in `pass.ts`.

2. **`packages/render/src/cliff-spray/*` (#2929):**
   - Added a pre-allocated `result: { visibleCount, cacheHit }` slot on `CliffSprayScratch` so `packCliffSprayInto` mutates and returns `scratch.result` cleanly with zero per-frame heap allocations.
   - Pre-allocated `#colorAttachment`, `#depthAttachment`, and `#passDesc` on `CliffSprayPass` in `pass.ts`, added standalone `applySharedColorViewport`, and wrapped standalone `pass.end()` + view reference clearing in nested `try/finally`.
   - Added `scratch.result` identity checks and standalone descriptor-reuse / `try/finally` exception cleanup assertions in `pass.test.ts`.

3. **`apps/web/src/mcp-connect/boot.ts` + `mcp-connect.browser.test.ts` (#2927):**
   - Wired shared `shouldHandlePanelEscape`, `isCleanViewActive`, and `hasOpenModalDialog` from `../keyboard-guards.ts` via an own-dialog-excluding `escapeGuardDoc` wrapper so capture `Escape` respects stacked modals, editable controls, IME `229`, modifiers, and Clean View.
   - Added `<dialog>` native `'close'` listener (`syncClosedUiState`), Clean View focus restoration guard (`restoreFocusIfVisible`), and `getBoundingClientRect()` padding-box click guard on backdrop clicks.
   - Fixed `@media (forced-colors: active)` button colors (`ButtonFace` / `ButtonText`) and added `Highlight` `:focus-visible` outline. Added Chromium regression tests for all guards.

4. **`apps/web/src/agent-explorer/boot.ts` + `agent-explorer-v3.browser.test.ts` (#2936):**
   - Darkened `.aw-ae-copy-btn:hover` background from `#0284c7` (`3.91:1` WCAG AA fail) to `#035388` (`>= 4.5:1` contrast with `#f8fafc`).
   - Completed `@media (forced-colors: active)` styling with `ButtonFace` / `ButtonText` on buttons, `Highlight` / `HighlightText` on `.aw-ae-chip[aria-pressed="true"]` and `.aw-ae-btn[aria-pressed="true"]`, and `Highlight` `:focus-visible` outlines. Verified contrast and forced-colors stylesheet rules in `agent-explorer-v3.browser.test.ts`.

## Verification & Measurements

- `pnpm exec biome check packages/render/src/cloud-lightning packages/render/src/cliff-spray apps/web/src/mcp-connect apps/web/src/agent-explorer docs/log/2026-12-09-fix-2989-cloud-lightning-cliff-spray-mcp-agent-explorer.md` — passed (`Checked 19 files`, 0 issues)
- `pnpm --filter @arcward/render exec tsc --noEmit` — passed (0 errors)
- `pnpm --filter @arcward/web exec tsc --noEmit` — passed (0 errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/cloud-lightning/ src/cliff-spray/` — passed (`2/2` files, `12/12` tests; `[cliff-spray] CPU warm pack: ms=0.0105 normalised=0.0105 (factor=1.00)`, `[cloud-lightning] warm CPU packCloudLightningInto: normalised=0.0171 ms/frame`)
- `pnpm --filter @arcward/web exec vitest run --project node src/mcp-connect/ src/agent-explorer/` — passed (`2/2` files, `14/14` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/wgsl/wgsl-compile.browser.test.ts src/cloud-lightning/pass.browser.test.ts src/cliff-spray/pass.browser.test.ts` — passed (`3/3` files, `7/7` tests on Apple Metal 3; `[cliff-spray] gpu.cliff-spray 1080p high (f16=true, sw=false, drawn=38, calls=1): p50=0.1040 ms p95=0.5877 ms (n=16)`, `[cloud-lightning] 1080p high warm encode: normalised=0.110 ms, f16=true, cells=32, cacheHit=true, scanned=0, software=false, cap=2.5 ms`)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/mcp-connect/mcp-connect.browser.test.ts src/agent-explorer/agent-explorer-v3.browser.test.ts` — passed (`2/2` files, `2/2` tests)
- `node tools/check/src/cli.ts` — passed (`16/16` checks: `layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene`)
- `pnpm --filter @arcward/web run build` — passed (`1733 modules transformed`, built in `1.32s`)
