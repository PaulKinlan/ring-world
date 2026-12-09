# Session Log — 2026-12-08 — Fix `Renderer.resize()` non-finite inputs & `Renderer.#setup()` partial GPU leaks (`#926` PR 2/2)

- **Tool/model:** Antigravity (`render-taa`), finishing PR 2/2 for `#926` cleanly behind `PR #925` (`c0eac24`) and disjoint from `PR #933` (`packages/render/src/worker.ts`, PR 1/2).
- **Files changed:**
  - `packages/render/src/frame/renderer.ts`:
    - Sanitized `width`, `height`, and `dpr` in `Renderer.resize(width, height, dpr)` using `Number.isFinite(...) && ... > 0` before computing `Math.round(width * safeDpr)`, clamping outputs cleanly to `[1, maxTextureDimension2D]` instead of propagating `NaN` or `Infinity` into `#width`/`#height`/`#out.resize()`.
    - Wrapped `Renderer.#setup()` after `device.lost.then(...)` (`CanvasOutput` / `TextureOutput`, `#uniformBuffer`, `ToneMap`, `GpuTimer`, `onDevice`, and `#initPasses`) in `try / catch`, assigning `#out`, `#uniformBuffer`, `#toneMap`, `#timer`, and `#gpu` cleanly and tearing down (`#teardown()` + `device.destroy()` + clearing `#gpu`) on any setup error or `destroy()` during `#initPasses()`, preventing leaked GPU resources and spurious `#onLost` recovery.
  - `packages/render/src/frame/renderer.test.ts`: Added 6 Node unit tests (written TDD before the fix, where all 6 failed as expected and now pass) covering `NaN`/`Infinity`/`<= 0` `resize()` inputs, `CanvasOutput` configure error, `#uniformBuffer` OOM, `ToneMap` pipeline OOM, `GpuTimer` OOM + `onDevice` throw (verifying `device.lost` triggers zero spurious recovery), and `destroy()` called mid-`#initPasses()`.
  - `docs/log/2026-12-08-fix-926-renderer-setup-resize.md`: This log.

## Verification (post-final-edit)

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render exec biome check src/frame/renderer.ts src/frame/renderer.test.ts`: PASS (`2` files, `0` issues)
- `TURBO_SCM_BASE=origin/main pnpm turbo run typecheck lint --affected`: PASS (`4/4` tasks; `@arcward/render` `338` files, `@arcward/web` `166` files)
- `pnpm --filter @arcward/render exec vitest run --project node`: PASS (`90/90` files, `550/550` tests in `2.97 s`, including `src/frame/renderer.test.ts` `6/6`)
- `pnpm --filter @arcward/web build`: PASS (`401` modules in `379 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/frame/renderer.browser.test.ts src/frame/worker.browser.test.ts src/frame/capture.browser.test.ts src/frame/hifi.browser.test.ts`: PASS (`4/4` files, `16/16` tests in `7.03 s`)
