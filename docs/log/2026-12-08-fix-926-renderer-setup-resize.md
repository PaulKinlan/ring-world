# Session Log — 2026-12-08 — Follow-up rollback guards for `Renderer.#setup()` (`onDevice`, `#initPasses`, mid-init `destroy()`, Refs `#926`)

- **Tool/model:** Antigravity (`render-taa`), following up cleanly on `origin/main@0f92932` (`PR #949`, which closed `#926` with `Renderer.resize()` and synchronous `#setup()` allocation rollback but left `onDevice`, `await #initPasses(gen)`, and post-await `#destroyed` outside the `try / catch`).
- **Files changed (delta vs `origin/main`):**
  - `packages/render/src/frame/renderer.ts`:
    - Extended `Renderer.#setup()`'s `try / catch` block across `this.uniforms.resetHistory()`, `this.#opts.onDevice?.(gpu)`, `await this.#initPasses(gen)`, and a post-await `if (this.#destroyed)` check (rejecting with `'renderer destroyed during start'`, consistent with post-`createGpu` destruction).
    - On rollback, captures `owned = !this.#destroyed || this.#gpu === gpu`, clears `this.#gpu = null` BEFORE destroying resources so resolving `device.lost` cannot trigger spurious `#onLost` recovery, destroys `timer`, `uniformBuffer`, and `out` once each inside isolated `try / catch` blocks before running `#teardown()` and `device.destroy()` (avoiding double-destroy when `destroy()` already ran mid-`#initPasses()`).
  - `packages/render/src/frame/renderer.test.ts`: Preserved all 4 existing `#949` tests and added 2 regression tests covering (1) `onDevice()` throw rolling back `timer`, buffers, `CanvasOutput`, and `GPUDevice` with isolated secondary `device.destroy()` throw and zero spurious `#onLost` recovery / `onFatal`, and (2) `destroy()` called while `await #initPasses()` is pending rejecting `start()` cleanly with exact single `device.destroy()`.
  - `docs/log/2026-12-08-fix-926-renderer-setup-resize.md`: This log.

## Verification (post-final-edit)

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render exec biome check src/frame/renderer.ts src/frame/renderer.test.ts`: PASS (`2` files, `0` issues)
- `TURBO_SCM_BASE=origin/main pnpm turbo run typecheck lint --affected`: PASS (`18` packages in scope, `0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node`: PASS (`90/90` files, `560/560` tests in `3.19 s`, including `src/frame/renderer.test.ts` `6/6`)
- `pnpm --filter @arcward/web build`: PASS (`408` modules in `353 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/frame/renderer.browser.test.ts`: PASS (`1/1` file, `9/9` tests in `1.32 s`)
