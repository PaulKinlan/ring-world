# 2026-12-09 — Clear all 6 reusable attachment view references in PrepassPass finally blocks (#1418)

Tool/model: `antigravity gemini-4-neon` (`terrain-fix`)
Branch: `antigravity/fix-1418-prepass-views`
Issue: `#1418`

## What changed

- **`packages/render/src/prepass/pass.ts`:** Cleared `#normalAttachment.view`, `#motionAttachment.view`, and `#opaqueDepth.view` in `opaquePass`'s `finally` block, and `#waterDepthAttachment.view`, `#waterSurfaceAttachment.view`, and `#waterDepthStencil.view` in `waterPass`'s `finally` block so destroyed `GPUTextureView`s are never retained across frames, TAA dynamic-resolution resizes, or participant throws.
- **`packages/render/src/prepass/pass.test.ts`:** Added Node regression test verifying all 6 attachment views are cleared to `undefined` after normal `encode()` and when either opaque or `waterSurface` participants throw.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm --filter @arcward/render run typecheck`: PASS
- `pnpm --filter @arcward/render run lint` (`biome check .`, 408 files): PASS (`0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/prepass/pass.test.ts`: **1/1 file, 4/4 tests PASS** (`201 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/frame/hifi.browser.test.ts`: **1/1 file, 4/4 tests PASS** (`2.01 s`)
