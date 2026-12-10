# Session Log — 2026-12-10 — Fix `pr-quality-guards` in `UpperSpritesPass` (`main-red` prevention)

- **Tool / Model:** `antigravity gemini-4-neon` (`@terrain-fix`)
- **Branch:** `antigravity/fix-upper-sprites-quality-guards`
- **Owned Files:** `packages/render/src/upper-sprites/{pass.ts,pass.browser.test.ts}` + this log

## Summary

Resolved the 7 `pr-quality-guards` violations introduced when `#3147` (`?flags=upper-sprites`) landed right alongside `#3214` (`tools/check/src/pr-quality-guards.ts`):

1. Added `applySharedColorViewport(rp, w, h)` inside the standalone `ctx.encoder.beginRenderPass(this.#passDesc)` block in `packages/render/src/upper-sprites/pass.ts` so scaled internal render targets always render to the exact viewport.
2. Removed all 6 raw `performance.now()` calls inside `UpperSpritesPass.encode()` and switched `packages/render/src/upper-sprites/pass.browser.test.ts` to measure warm 1080p frame budget via `@arcward/perfkit` `measureBudget`.

## Verification

- `node tools/check/src/cli.ts`: `0` errors in `packages/render/src/upper-sprites/`
- `biome check packages/render/src/upper-sprites/`: PASS (`5` files, `0` issues)
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS (`0` errors)
- `@arcward/render` Node Vitest (`src/upper-sprites/pass.test.ts`, `src/frame/passes.test.ts`): PASS (`2/2` files, `8/8` tests)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`src/upper-sprites/pass.browser.test.ts`): PASS (`1/1` file, `2/2` tests)
