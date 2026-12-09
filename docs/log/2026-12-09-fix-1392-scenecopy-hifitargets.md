# 2026-12-09 — Clear SceneCopyPass texture refs in finally and reset HifiTargets.depthCopyRequested on destroy (#1392)

- **Tool / model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Issue:** #1392
- **Branch:** `antigravity/fix-1392-scenecopy-hifitargets`

## What changed
- `packages/render/src/scene-copy/pass.ts`:
  - Wraps both `copyTextureToTexture` calls in `try/finally`, clearing `#colorSrc.texture`, `#colorDst.texture`, `#depthSrc.texture`, and `#depthDst.texture` unconditionally on exit and throw so transient/resized `GPUTexture` handles are never retained across frames.
  - Guards copy dimensions with `Number.isFinite` and floors integer extents cleanly.
- `packages/render/src/scene-copy/pass.test.ts`:
  - Added dedicated Node unit tests verifying color/depth copy extents, non-finite/aliased/mismatched skips, and unconditional texture-ref clearing on normal exit and throw.
- `packages/render/src/frame/hifi-targets.ts` & `packages/render/src/frame/hifi-targets.test.ts`:
  - Resets `this.#depthCopyRequested = false` in `HifiTargets.destroy()` so reused instances do not retain an unwanted `hifi.depthCopy` allocation, with a regression test.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `@arcward/render` `typecheck` & `lint` (`391` files, `0` issues): PASS
- `@arcward/render` Node (`src/scene-copy/`, `src/frame/`): **10/10 files, 52/52 tests PASS** (`593 ms`)
- `@arcward/render` Chromium WebGPU (`src/frame/hifi.browser.test.ts`): **1/1 file, 4/4 tests PASS** (`468 ms`)
