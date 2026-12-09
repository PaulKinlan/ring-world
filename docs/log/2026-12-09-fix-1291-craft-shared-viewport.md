# 2026-12-09 — fix(render/craft): sharedColorPass internal-res viewport/scissor & attachment cleanup (#1291)

Tool / model: `[antigravity gemini-flash-next]`

## What was done

- Fixed `packages/render/src/craft/pass.ts` for `#1291`:
  - Read `targets.internalWidth` / `targets.internalHeight` (falling back to `ctx.width` / `ctx.height`) for coalesced `sharedColorPass` `setViewport` / `setScissorRect` so TAA dynamic resolution (`internalWidth < outputWidth`) never sets a viewport/scissor larger than the shared scene-color texture attachment.
  - Guarded `typeof shared.encoder.setViewport === 'function'` and `typeof shared.encoder.setScissorRect === 'function'`.
  - Cleared `this.#colorAttachment.view = undefined as unknown as GPUTextureView` inside the standalone `try/finally` block (including if `beginRenderPass` or `draw` throws).
- Added unit tests in `packages/render/src/craft/wiring.test.ts` (`0` overlap with `PR #1152` or `PR #1274`) covering TAA dynres coalesced viewport/scissor sizing, minimal mock encoder fallback, and throwing standalone attachment cleanup.

## Verification

- `pnpm --filter @arcward/render exec biome check --write src/craft/pass.ts src/craft/wiring.test.ts`: 2 files checked, 0 errors, 0 warnings.
- `pnpm --filter @arcward/render exec vitest run --project node src/craft/`: **3 files, 17/17 tests PASS** (`790 ms`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/craft/pass.browser.test.ts`: **1 file, 3/3 tests PASS** (`1.67 s`, `0.0250 ms` normalised, `0` WebGPU validation errors).
- `node tools/check/src/cli.ts`: **PASS**.
- `pnpm turbo run typecheck lint --affected`: **4/4 PASS** (`1.049 s`).
- `pnpm --filter @arcward/web build`: **PASS** (`519` modules, `447 ms`).
