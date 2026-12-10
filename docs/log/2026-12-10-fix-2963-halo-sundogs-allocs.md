# 2026-12-10 — Fix `#2963`: Zero-Allocation `encode()` & Standalone Viewport in `halo-sundogs`

**Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)

## What was fixed (`Closes #2963`)

- **`packages/render/src/halo-sundogs/model.ts`:** Added optional mutable `resultOut?: HaloSundogsPackResult` parameter to `packHaloSundogsInto` (`writeResult` helper) so every return path mutates a pre-allocated slot with zero heap allocations while remaining 100% backwards-compatible for existing callers.
- **`packages/render/src/halo-sundogs/pass.ts`:**
  - Replaced the per-frame `HaloSundogsPackInput` object literal in `encode()` with pre-allocated `#packInput` and `#packResult` fields on `HaloSundogsPass` (mutated in-place -> zero per-frame allocations).
  - Added HiFi-TAA-safe `applySharedColorViewport(pass, ctx.targets?.internalWidth, ctx.targets?.internalHeight, ctx.width, ctx.height)` to the standalone fallback render pass.
- **`packages/render/src/halo-sundogs/pass.test.ts`:** Added assertions verifying exact `resultOut` reference reuse across `'ok'` and skip paths plus `setViewport` / `setScissorRect` on the standalone fallback render pass.

## Verification

- `pnpm exec biome check packages/render/src/halo-sundogs`: **0 issues**
- `pnpm exec tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **16/16 checks PASS**
- `@arcward/render` Node Vitest (`src/halo-sundogs/pass.test.ts`, `src/frame/passes.test.ts`): **PASS**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`src/halo-sundogs/pass.browser.test.ts`): **PASS**
