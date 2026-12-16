# Log: Modularize `packages/render/src/resolve/pass.ts` (#6964)

- **Issue:** #6964 (Refs #5374)
- **Date:** 2026-12-16
- **Branch:** `antigravity/render-resolve-pass-split-6964`

## Changes

Split `packages/render/src/resolve/pass.ts` (`1,424` LOC, `0` inline WGSL) into four strictly acyclic submodules (`<= 600` LOC each) and graduated `packages/render/src/resolve/pass.ts` out of `tools/check/src/ratchets/god-files-allowlist.json` (`-1,424` allowlist cap LOC):

- `packages/render/src/resolve/pass.ts` (`576` LOC): `ResolvePass` class facade, `createDynResController` wiring via `#dynresFor`, `frameHooks`, parameter setters/getters, compute/render `encode` paths (preserving standalone `beginRenderPass` paired directly with `applySharedColorViewport`), `destroy`, default factory, and all public re-exports.
- `packages/render/src/resolve/pass-shared.ts` (`278` LOC): constants (`flag`, `RENDER_DYNRES_EVENT`, `RENDER_TIER_HEAVY_EVENT`, `RESOLVE_MAX_RADIANCE`, `RESOLVE_*_WGSL`, `MOTION_CLEAR_VALUE`, layout/workgroup constants), public interfaces (`ResolveOptions`, `ResolveFrameHooks`, `ResolveStats`), `BoundSlot` helpers, and `DynamicResolution` controller builder (`createDynResController`).
- `packages/render/src/resolve/pass-gpu.ts` (`548` LOC): `ResolveGpuState`, `createResolveGpuState`, `initResolveGpuResources` (incl. `shader-f16` fallback and generation guards), `destroyResolveGpuResources`, `acquireResolveSlot`, `sharedResolveEntries`, `resolveRenderGroupFor`, `resolveComputeGroupFor`, `selectSpecializedCsResolve`, and `uploadResolveParams`.
- `packages/render/src/resolve/pass-seed.ts` (`321` LOC): optional SIMD32 subgroup quarter-res bloom seed state (`createResolveSeedState`, `initResolveSeedCapabilities`, `destroyResolveSeed`), async specialization (`selectResolveSeedPipeline`), and bind group caching (`resolveSeedGroupFor`).
- `tools/check/src/ratchets/god-files-allowlist.json`: removed `"packages/render/src/resolve/pass.ts": 1424`.

## Verification

- `pnpm exec biome check --write` passed.
- `node tools/check/src/cli.ts` passed (all `24` repo checks green).
- `pnpm --filter @arcward/render exec tsc --noEmit` passed.
- `pnpm --filter @arcward/render exec vitest run --project node src/resolve/ src/device/pipeline-constants.test.ts src/device/tier1-formats.test.ts src/frame/quality-preset.test.ts src/worker.test.ts` passed (`11` test files, `96` tests).
- Stage-1 off-GPU workspace gate (`pnpm check --strict --browser=none`, incl. `bundle-budget`) and Stage-2 Chromium + `@arcward/tool-bench test:browser` (`17/17` visual refs) recorded on the PR.
