# 2026-12-08 fix #463: move ShaderDebugPass before resolve/post

Tool and model: Antigravity (`[antigravity claude-fable-5.2-high]`).
Branch: `antigravity/fix-463-shader-debug-order` (`PR #464`). Issue: #463.

## Status

Complete and ready for review on **PR #464** (`Closes #463`) after merging `origin/main` (`417737f`, including `#455` / `PR #468` moving `DebugGridPass` to `DEBUG_GRID_ORDER = 790`).

## What I did

- **`packages/render/src/shader-debug/pass.ts`**: Changed `SHADER_DEBUG_ORDER` from `910` to `PASS_ORDER.resolve - 5` (`795`, so the four inspector modes `split`/`depth`/`normals`/`distance` run at `795..798`), strictly after `DEBUG_GRID_ORDER` (`790`) and strictly before `PASS_ORDER.resolve` (`800`) and `PASS_ORDER.post` (`850`), allowing M1.5 resolve/post to present `?flags=shader-debug*` writes to `ctx.colorView`.
- **`packages/render/src/shader-debug/shader-debug.wgsl`**: Updated the header comment to orders `795..798`.
- **`packages/render/src/shader-debug/pass.test.ts`**: Added a unit test verifying `SHADER_DEBUG_ORDER === PASS_ORDER.resolve - 5` and all four modes fall strictly in `(790, PASS_ORDER.resolve)` and `< PASS_ORDER.post`.
- **`packages/render/src/shader-debug/pass.browser.test.ts`**: Replaced `expect(SHADER_DEBUG_ORDER).toBeGreaterThan(900)` with bounds assertions against `DEBUG_GRID_ORDER` (`790`) and `PASS_ORDER.resolve` (`800`).

## Measurements / Checked

- Verified post-merge (`origin/main` `417737f`, final tree):
  - `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/shader-debug/pass.browser.test.ts`: `1/1` file passed, `2/2` tests passed (`1.19 s`, headless Apple Metal 3).
  - `pnpm --filter @arcward/render exec vitest run --project node src/shader-debug`: `1/1` file passed, `3/3` tests passed.
  - `pnpm check` (full affected workspace `typecheck`, `lint`, `test`, `tools/check`).

## Left unfinished

- None.
