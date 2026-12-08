# 2026-12-08 — Fix #455: move `DebugGridPass` before `PASS_ORDER.resolve` (800) / `post` (850)

- **Agent:** `[antigravity gemini-4-neon]`
- **Issue:** #455 (`bug(render/debug): DebugGridPass at order 900 draws into ctx.colorView after resolve (800) / post (850)`)
- **Branch:** `antigravity/fix-455-debug-grid-order`

## Root cause

`DebugGridPass` (`packages/render/src/debug/pass.ts`) draws depth-tested linear HDR lines (`rgba16float`, `depth32float` reversed-Z) into `ctx.colorView` and `ctx.depthView`. Previously it registered at `PASS_ORDER.debug = 900`, which executes **after** M1.5 `ResolvePass` (`PASS_ORDER.resolve = 800`, snapshotting `ctx.colorView` into `historyWrite`) and `PostPass` (`PASS_ORDER.post = 850`, tone-mapping to the swapchain), making `?flags=debug-grid` invisible whenever either M1.5 pass is active.

## Changes

- `packages/render/src/debug/pass.ts`: Exported `DEBUG_GRID_ORDER = PASS_ORDER.resolve - 10` (`790`) and updated `DebugGridPass.order` to `DEBUG_GRID_ORDER` (following the same local-order precedent as `SKY_PASS_ORDER = 260` in `packages/render/src/sky/pass.ts`, keeping `packages/core`'s `PASS_ORDER.debug = 900` reserved for post-presentation overlay debug passes and avoiding any conflict with open PR #368).
- `packages/render/src/debug/pass.test.ts`: Added Node unit test verifying `DEBUG_GRID_ORDER` runs strictly after every scene pass (`prepare`..`clouds`) and strictly before `PASS_ORDER.resolve` (800), `PASS_ORDER.post` (850), and `PASS_ORDER.debug` (900).
- `packages/render/src/debug/pass.browser.test.ts`: Added WebGPU regression test with mock `resolve` (order 800, snapshotting `ctx.colorView`) and `post` (order 850) passes proving `Renderer` schedules `['debug', 'mock-resolve', 'mock-post']` and that non-black debug-grid ground pixels are already present in `ctx.colorView` at `PASS_ORDER.resolve` (800).
- `docs/design/34-rendering-pipeline.md`: Documented `DebugGridPass`'s local pre-resolve order (`790`) alongside `SKY_PASS_ORDER` (`260`).

## Found while working

- Filed #463: `ShaderDebugPass` (`packages/render/src/shader-debug/pass.ts`) registers at `SHADER_DEBUG_ORDER = 910` and likewise draws into `ctx.colorView` (`rgba16float`) after resolve/post. Kept out of this PR per `AGENTS.md` scope rules (`DEBUG_GRID_ORDER = 790` stays strictly before `910`, so existing `shader-debug` tests keep reading `DebugGridPass` depth).

## Checks

- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/render typecheck`: passed (0 errors).
- `pnpm --filter @arcward/render lint`: passed (140 files, 0 issues).
- Targeted tests (`src/debug/`, `src/frame/passes.test.ts`, `src/frame/renderer.browser.test.ts`, `src/shader-debug/pass.browser.test.ts`): **5/5 files, 11/11 tests passed** (incl. `debug-grid-128x72.json` golden `28/9216` px diff, floating-origin `0/9216` px diff, and the new resolve-snapshot regression test).
- `TURBO_SCM_BASE=origin/main pnpm check`: repo checks passed + Turbo **6/6 tasks successful** in **37.1 s** (`@arcward/render` 43/43 test files + `@arcward/web` 21/21 isolated + 6/6 copy-fallback, incl. `draws the debug grid only when asked`).
