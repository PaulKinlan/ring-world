# 2026-12-08 fix #463: move ShaderDebugPass before resolve/post

Tool and model: Antigravity (`[antigravity claude-fable-5.2-high]`).
Branch: `antigravity/fix-463-shader-debug-order`. Issue: #463.

## Status

Staged cleanly inside `packages/render/src/shader-debug/**` (`Closes #463`), held as a **draft** pull request strictly until `#455` (`DebugGridPass` `900 -> 790`) merges to `main`, because `src/shader-debug/pass.browser.test.ts` inspects `DebugGridPass`'s reversed-Z depth buffer.

## What I did

- **`packages/render/src/shader-debug/pass.ts`**: Changed `SHADER_DEBUG_ORDER` from `910` to `PASS_ORDER.resolve - 5` (`795`, so the four inspector modes `split`/`depth`/`normals`/`distance` run at `795..798`), strictly after `DEBUG_GRID_ORDER` (`790`) and strictly before `PASS_ORDER.resolve` (`800`) and `PASS_ORDER.post` (`850`), allowing M1.5 resolve/post to present `?flags=shader-debug*` writes to `ctx.colorView`.
- **`packages/render/src/shader-debug/shader-debug.wgsl`**: Updated the header comment to document orders `795..798`.
- **`packages/render/src/shader-debug/pass.test.ts`**: Added a unit test verifying `SHADER_DEBUG_ORDER === PASS_ORDER.resolve - 5` and all four modes fall strictly in `(790, PASS_ORDER.resolve)` and `< PASS_ORDER.post`.
- **`packages/render/src/shader-debug/pass.browser.test.ts`**: Replaced `expect(SHADER_DEBUG_ORDER).toBeGreaterThan(900)` with bounds checks placing `SHADER_DEBUG_ORDER` and all four `instance.order` values strictly in `(790, PASS_ORDER.resolve)`.

## Measurements / Checked

- `pnpm exec biome check packages/render/src/shader-debug docs/log/2026-12-08-fix-463-shader-debug-order.md`: `4` files checked, `0` errors.
- `pnpm --filter @arcward/render typecheck`: exit `0`.
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl`.
- `pnpm --filter @arcward/render exec vitest run --project node src/shader-debug`: `1` file passed, `3/3` tests passed.

## Left unfinished

- Merge `origin/main` once `#455` (`DebugGridPass` order `790`) lands, run `pnpm check` and `src/shader-debug/pass.browser.test.ts`, and mark the PR ready for review.
