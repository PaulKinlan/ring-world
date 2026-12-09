# 2026-12-09 — Optional `shader-f16` Device Feature (`Refs #736, #2280`)

**Agent:** `[antigravity hydrogen-l-tf-high]` (`render-sky`)
**Branch:** `antigravity/feat-render-device-optional-shader-f16`

## Summary

- Updated [`packages/render/src/device/device.ts`](../../packages/render/src/device/device.ts) (`createGpu`) to inspect `adapter.features?.has('shader-f16')` and push `'shader-f16'` to `requiredFeatures` only when supported by the adapter.
- Wrapped `adapter.requestDevice({ requiredFeatures, label: 'arcward' })` in a `try/catch` fallback: if `hasShaderF16` is `true` and requesting `'shader-f16'` throws, it retries `adapter.requestDevice` without `'shader-f16'` so software/legacy adapters never regress.
- Added Node unit test coverage in [`packages/render/src/device/device.test.ts`](../../packages/render/src/device/device.test.ts) (`requests shader-f16 optionally when supported and falls back cleanly if requestDevice rejects it`) covering:
  1. Adapter supporting `'shader-f16'` -> `'shader-f16'` included in `requiredFeatures`.
  2. Adapter without `'shader-f16'` -> `'shader-f16'` omitted from `requiredFeatures`.
  3. Adapter rejecting `'shader-f16'` during `requestDevice` -> retries cleanly without `'shader-f16'` and resolves.
- Extended [`packages/render/src/device/vram.browser.test.ts`](../../packages/render/src/device/vram.browser.test.ts) to assert `dev.features.has('shader-f16') === true` on live `Renderer` devices whenever `adapter?.features.has('shader-f16')` is supported.

## Verification

- `pnpm --filter @arcward/render exec vitest run --project node src/device/`: `3/3` files, `21/21` tests PASS (`device.test.ts` `5/5`, `vram.test.ts` `8/8`, `gpu-timer.test.ts` `8/8`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/device/vram.browser.test.ts`: `1/1` file (`1/1` test) PASS in `721ms` (`4.42s` total) on Chromium WebGPU (Apple Metal 3).
- Bare `/` Metal 3 smoke (`great-bare-high-1080p`, `/r/amber-hollow?class=great&t=0.5`, `quality: 'high'`, `1920x1080`, `2s`, `65` frames): `0` errors (`gpu.water` p50 `0.599 ms`, `gpu.terrain` p50 `1.763 ms`, `gpu.prepass` p50 `1.297 ms`).
- `pnpm exec biome check packages/render/src/device/ docs/log/2026-12-09-feat-render-device-optional-shader-f16.md`: PASS (re-run on final commit).
- `pnpm --filter @arcward/render run typecheck && pnpm --filter @arcward/render run lint`: PASS (`0` errors, `603` files checked).
- `pnpm --filter @arcward/web run typecheck && pnpm --filter @arcward/web run lint && pnpm --filter @arcward/web build`: PASS (`445` files checked, `938` modules built).
- `node tools/check/src/cli.ts`: PASS.
