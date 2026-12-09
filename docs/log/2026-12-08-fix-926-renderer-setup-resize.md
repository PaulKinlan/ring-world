# Session Log — 2026-12-08 — Fix `Renderer.resize()` non-finite inputs & `Renderer.#setup()` partial GPU leaks (`#926` PR 2/2)

- **Tool/model:** Antigravity (`render-taa`), finishing PR 2/2 for `#926` cleanly behind `PR #925` (`c0eac24`) and disjoint from `PR #933` (`packages/render/src/worker.ts`, PR 1/2).
- **Files changed:**
  - `packages/render/src/frame/renderer.ts`:
    - Added `sanitizeDimension()` and `sanitizeMaxDim()` so constructor `opts.size?.width`/`height` fall back cleanly to `640`/`360` and clamp to `[1, 8192]` instead of accepting `NaN`, non-finite, or `<= 0` bounds, and guarded `#setup()` initial `CanvasOutput.resize()` with `this.#width > 0 && this.#height > 0`.
    - Updated `Renderer.resize(width, height, dpr)` to ignore non-finite or `<= 0` `width`/`height`/`dpr` inputs without mutating existing valid `#width`/`#height`/`#out`, while clamping valid dimensions against `sanitizeMaxDim(this.#gpu?.device.limits.maxTextureDimension2D)`.
    - Wrapped `Renderer.#setup()` (`CanvasOutput` / `TextureOutput`, `#uniformBuffer`, `ToneMap`, `GpuTimer`, `onDevice`, `#initPasses`, and post-await `#destroyed` check) in `try / catch`, isolating secondary cleanup (`#teardown()` and `device.destroy()`) inside inner `try / catch` blocks and clearing `#gpu` on rollback so GPU resources are freed and `device.lost` never triggers spurious `#onLost` recovery.
  - `packages/render/src/frame/renderer.test.ts`: Added 6 Node TDD unit tests covering constructor `opts.size` sanitization (`NaN`/`-5` fallback, `20000x10000` clamp), non-finite/`<= 0` `resize()` preservation + `maxTextureDimension2D: NaN` fallback, `CanvasOutput` configure error, `#uniformBuffer` OOM + secondary `device.destroy()` throw isolation, `ToneMap` pipeline OOM, `GpuTimer` OOM + `onDevice` throw (verifying `device.lost` triggers zero spurious recovery), and `destroy()` mid-`#initPasses()`.
  - `docs/log/2026-12-08-fix-926-renderer-setup-resize.md`: This log.

## Verification (post-final-edit)

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render exec biome check src/frame/renderer.ts src/frame/renderer.test.ts`: PASS (`2` files, `0` issues)
- `TURBO_SCM_BASE=origin/main pnpm turbo run typecheck lint --affected`: PASS (`4/4` tasks; `@arcward/render` `338` files, `@arcward/web` `166` files)
- `pnpm --filter @arcward/render exec vitest run --project node`: PASS (`90/90` files, `550/550` tests in `3.06 s`, including `src/frame/renderer.test.ts` `6/6`)
- `pnpm --filter @arcward/web build`: PASS (`401` modules in `354 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/frame/renderer.browser.test.ts`: PASS (`1/1` file, `9/9` tests in `1.64 s`; prior full `src/frame/{renderer,worker,capture,hifi}.browser.test.ts` run also `4/4` `16/16` in `7.03 s`)
